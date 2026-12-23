import "server-only";
import { LlmRateLimitedError, LlmUnavailableError, adminGate, parseJsonLoose } from "@agents/llm";
import { flattenSystem } from "@agents/prompts";
import { recordUsage } from "@agents/usage";
import { kieKey } from "@backend/lib/kie/client";

/**
 * The 3D agent's model: Claude through kie.ai, with the app's kie.ai key and its credits. Only 3D Studio uses it; the
 * app-wide model setting is left alone. Kie ignores JSON-schema output, so the answer is asked for as a tool call.
 */
const URL = "https://api.kie.ai/claude/v1/messages";
// a kie.ai key is allowed per model: on this app's key, only this Claude model answered (checked 2026-12-23)
export const KIE_CHAT_MODEL = process.env.STUDIO3D_KIE_MODEL?.trim() || "claude-opus-5-5";
const TIMEOUT_MS = 200_000;

interface Block {
  type: string;
  text?: string;
  input?: unknown;
}
export interface KieAnswer {
  code?: number;
  msg?: string;
  content?: Block[];
  stop_reason?: string;
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
}

/** The first whole JSON object in a text (Claude may put a code fence, or words, around it). */
function firstObject(text: string): string {
  const from = text.indexOf("{");
  let depth = 0;
  let quoted = false;
  for (let i = from; from >= 0 && i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "{") depth++;
    else if (c === "}" && !--depth) return text.slice(from, i + 1);
  }
  return text;
}

/** The answer's JSON: the tool call's input, else JSON written as text. */
export function readAnswer<T>(a: KieAnswer): T {
  if (a.stop_reason === "max_tokens") throw new Error("the scene was too big for one answer. Ask for it in smaller steps");
  const input = a.content?.find((b) => b.type === "tool_use")?.input;
  if (input && typeof input === "object") return input as T;
  if (typeof input === "string") return parseJsonLoose<T>(input);
  return parseJsonLoose<T>(firstObject((a.content ?? []).map((b) => b.text ?? "").join("")));
}

/** The instructions go in front of the newest message: in Kie's `system` field Claude followed them poorly. */
export const withInstructions = (system: string, messages: { role: "user" | "assistant"; content: string }[]) =>
  messages.map((m, i) =>
    i < messages.length - 1
      ? m
      : { ...m, content: `<instructions>\n${flattenSystem(system)}\n</instructions>\n\nFollow the instructions above for this request. Decide quickly, without planning in text. Answer by calling the "answer" tool once, with every operation in it.\n\n<request>\n${m.content}\n</request>` },
  );

/** A streamed answer put together. Errors come as a plain JSON body, or as an event in the middle of the stream. */
export function readStream(raw: string): KieAnswer {
  if (!/^data:/m.test(raw)) {
    const e = parse(raw) as (KieAnswer & { error?: { message?: string } }) | null;
    return e?.error ? { msg: e.error.message } : (e ?? {});
  }
  const blocks: { type: string; text: string }[] = [];
  const out: KieAnswer = { usage: {} };
  let ended = false;
  for (const line of raw.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const d = parse(line.slice(5)) as {
      type?: string;
      index?: number;
      content_block?: { type: string };
      delta?: { text?: string; partial_json?: string; stop_reason?: string };
      message?: { usage?: KieAnswer["usage"] };
      usage?: KieAnswer["usage"];
      error?: { message?: string };
    } | null;
    if (!d) continue;
    if (d.type === "error") return { code: 500, msg: d.error?.message };
    if (d.type === "content_block_start") blocks[d.index ?? 0] = { type: d.content_block?.type ?? "text", text: "" };
    if (d.type === "content_block_delta") {
      const b = blocks[d.index ?? 0];
      if (b) b.text += d.delta?.partial_json ?? d.delta?.text ?? "";
    }
    if (d.type === "message_stop") ended = true;
    if (d.delta?.stop_reason) [out.stop_reason, ended] = [d.delta.stop_reason, true];
    Object.assign(out.usage!, d.message?.usage, d.usage);
  }
  if (!ended) return { code: 500, msg: "the answer broke off" };
  out.content = blocks.filter((b) => b && (b.type === "text" || b.type === "tool_use")).map((b) => (b.type === "tool_use" ? { type: b.type, input: b.text } : b));
  return out;
}
function parse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

export const hasKieChat = async () => !!(await kieKey()).key;

export async function kieChatJson<T>(o: { system: string; messages: { role: "user" | "assistant"; content: string }[]; schema: Record<string, unknown>; signal?: AbortSignal }): Promise<T> {
  const { key } = await kieKey();
  if (!key) throw new LlmUnavailableError("There's no kie.ai key yet. An admin can add it in the Admin console, under API keys.");
  await adminGate("kie", KIE_CHAT_MODEL);
  const limit = AbortSignal.timeout(TIMEOUT_MS);
  const first = o.messages.findIndex((m) => m.role === "user");
  const request = JSON.stringify({
    model: KIE_CHAT_MODEL,
    max_tokens: 20_000,
    // streamed: Kie answers 500 when a whole answer takes longer than about 75 seconds
    stream: true,
    messages: withInstructions(o.system, o.messages.slice(Math.max(0, first))),
    tools: [{ name: "answer", description: "The reply to the user and the scene operations.", input_schema: o.schema }],
  });
  const ask = async (): Promise<KieAnswer> => {
    const res = await fetch(URL, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, signal: o.signal ? AbortSignal.any([o.signal, limit]) : limit, body: request });
    const answer = readStream(await res.text());
    return answer.content || answer.code ? answer : { ...answer, code: res.ok ? 500 : res.status };
  };
  let body: KieAnswer;
  try {
    body = await ask();
    // Kie's own hiccups: once more (a failed answer isn't charged)
    if (!body.content && (body.code ?? 0) >= 500) body = await ask();
  } catch (e) {
    if (o.signal?.aborted) throw Object.assign(new Error("Cancelled"), { name: "AbortError" });
    if ((e as Error).name === "TimeoutError") throw new LlmUnavailableError("Kie.ai took too long to answer. Try again, or ask for less at once.");
    throw new LlmUnavailableError("Can't reach kie.ai. Check the internet connection and try again.");
  }
  if (!body.content) {
    const code = body.code ?? 500;
    if (code === 429) throw new LlmRateLimitedError("Kie.ai is busy right now. Try again in a minute.");
    if (code === 402) throw new LlmUnavailableError("The kie.ai balance is too low. Top up at kie.ai.");
    if (code === 401) throw new LlmUnavailableError(`The kie.ai key can't use ${KIE_CHAT_MODEL}. Allow that model for the key at kie.ai/api-key.`);
    throw new LlmUnavailableError(`Kie.ai had a problem (${body.msg || `error ${code}`}). Try again in a moment.`);
  }
  const u = body.usage ?? {};
  const cached = u.cache_read_input_tokens ?? 0;
  await recordUsage({ provider: "kie", model: KIE_CHAT_MODEL, purpose: "other" }, { input: (u.input_tokens ?? 0) + cached + (u.cache_creation_input_tokens ?? 0), cached, output: u.output_tokens ?? 0 });
  return readAnswer<T>(body);
}
