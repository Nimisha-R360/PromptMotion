import "server-only";
import path from "node:path";
import { DATA_DIR } from "@/lib/db";

/**
 * Text embeddings for memory recall (pgvector column `memories.embedding halfvec(384)`).
 *
 *  EMBEDDING_PROVIDER=local  (default) all-MiniLM-L6-v2 through transformers.js on the CPU: free, no key, ~25 MB model
 *                            downloaded once into data/models/hf, a few ms per short text.
 *  EMBEDDING_PROVIDER=openai text-embedding-3-small shortened to 384 dimensions (uses OPENAI_API_KEY).
 *  EMBEDDING_PROVIDER=off    no vectors: recall ranks by keywords, confidence and recency only.
 *
 * Every provider must return EMBEDDING_DIMS numbers (the column size). Callers treat `null` as "no vector" and carry
 * on: memory never blocks a turn.
 */
export const EMBEDDING_DIMS = 384;
const PROVIDER = (process.env.EMBEDDING_PROVIDER ?? "local").toLowerCase();
const LOCAL_MODEL = "Xenova/all-MiniLM-L6-v2";

type Extractor = (texts: string[], opts: { pooling: "mean"; normalize: boolean }) => Promise<{ tolist(): number[][] }>;

declare global {
  var __pmEmbedder: Promise<Extractor> | undefined;
}

function localEmbedder(): Promise<Extractor> {
  globalThis.__pmEmbedder ??= (async () => {
    const { env, pipeline } = await import("@huggingface/transformers");
    env.cacheDir = path.join(DATA_DIR, "models", "hf");
    return (await pipeline("feature-extraction", LOCAL_MODEL, { dtype: "q8", device: "cpu" })) as unknown as Extractor;
  })().catch((e) => {
    globalThis.__pmEmbedder = undefined;
    throw e;
  });
  return globalThis.__pmEmbedder;
}

async function openaiEmbed(texts: string[]): Promise<number[][]> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("EMBEDDING_PROVIDER=openai needs OPENAI_API_KEY");
  const res = await fetch("https://api.openai.com/v1/embeddings", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: process.env.OPENAI_EMBEDDING_MODEL ?? "text-embedding-3-small", input: texts, dimensions: EMBEDDING_DIMS }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`OpenAI embeddings: HTTP ${res.status}`);
  const body = (await res.json()) as { data: { index: number; embedding: number[] }[] };
  return body.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
}

export const embeddingsEnabled = () => PROVIDER !== "off";

/**
 * How relevant a memory must be to be recalled for a message. Recall relevance is 0.8·cosine + 0.2·keyword match for a
 * memory with a vector, keyword match alone for one without (embeddings off or slow, or a memory still waiting for
 * its vector). The scale belongs to the embedding model, not the chat model, so the floors live here: switching the
 * chat model (local → Claude) needs no recalibration; switching the embedding model needs the floors re-measured.
 *
 * local (all-MiniLM-L6-v2): calibrated on agents/tests/context-awareness.test.ts — the right memory scores a median
 *   0.48 and the best wrong one 0.25. A lower floor (0.2) was measured too: more noise, no extra right memories.
 *   Keyword match alone barely separates right from wrong (both ~0.12), so its floor only drops memories that share
 *   no word with the message.
 * openai (text-embedding-3-small): provisional, same values; recalibrate by running that test with
 *   EMBEDDING_PROVIDER=openai before relying on it.
 */
export interface RelevanceFloor {
  /** for memories matched with a vector */
  vector: number;
  /** for memories matched on keywords alone */
  keyword: number;
}
const RELEVANCE_FLOORS: Record<string, RelevanceFloor> = {
  local: { vector: 0.3, keyword: 0.05 },
  openai: { vector: 0.3, keyword: 0.05 },
};

export const relevanceFloor = (): RelevanceFloor => RELEVANCE_FLOORS[PROVIDER] ?? RELEVANCE_FLOORS.local;

/** One vector per text, or null when embeddings are off or unavailable (logged, never thrown). */
export async function embed(texts: string[]): Promise<number[][] | null> {
  if (!texts.length || !embeddingsEnabled()) return null;
  try {
    const vectors =
      PROVIDER === "openai" ? await openaiEmbed(texts) : (await (await localEmbedder())(texts, { pooling: "mean", normalize: true })).tolist();
    if (vectors.some((v) => v.length !== EMBEDDING_DIMS)) throw new Error(`expected ${EMBEDDING_DIMS} dimensions`);
    return vectors;
  } catch (e) {
    console.warn("[memory] embeddings unavailable:", (e as Error).message);
    return null;
  }
}

/** pgvector literal for a query parameter (`$1::halfvec`). */
export const toVector = (v: number[]) => `[${v.map((x) => (Number.isFinite(x) ? x.toFixed(6) : "0")).join(",")}]`;
