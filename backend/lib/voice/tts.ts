import "server-only";
import { spawn } from "node:child_process";
import path from "node:path";
import { DATA_DIR } from "@/lib/db";
import type { SlideVoice } from "@/runtime/types";

/**
 * Local text-to-speech with Kokoro (82M parameters, Apache-2.0) through kokoro-js on the CPU (onnxruntime-node).
 * The model (~90 MB, q8) downloads once from Hugging Face into data/models/hf; the voices ship inside kokoro-js.
 * Each sentence is spoken separately: that gives exact timings for the captions (and avoids the model's 510-token cap).
 *
 * ElevenLabs recordings (agents/voiceover.ts) are put together the same way: one recording per sentence, decoded to
 * the same samples (decodeSpeech) and joined by speakSentences, so both voices give the same MP3 and captions.
 */

const MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";
const SAMPLE_RATE = 24000;
/** speech compresses well: 48 kbps mono MP3 at 24 kHz is about 0.35 MB a minute */
const MP3_KBPS = 48;
/** pause between sentences, seconds */
const GAP = 0.28;

type Kokoro = import("kokoro-js").KokoroTTS;
type GenerateOptions = import("kokoro-js").GenerateOptions;

declare global {
  var __pmKokoro: Promise<Kokoro> | undefined;
  var __pmVoiceQueue: Promise<unknown> | undefined;
}

/** The model, loaded once per server process (kept across dev reloads). */
function engine(): Promise<Kokoro> {
  globalThis.__pmKokoro ??= (async () => {
    const { env } = await import("@huggingface/transformers");
    env.cacheDir = path.join(DATA_DIR, "models", "hf");
    const { KokoroTTS } = await import("kokoro-js");
    return KokoroTTS.from_pretrained(MODEL_ID, { dtype: "q8", device: "cpu" });
  })().catch((e) => {
    globalThis.__pmKokoro = undefined;
    throw new Error(`The voice model could not be loaded (${(e as Error).message}). The first use downloads it (~90 MB) from Hugging Face.`);
  });
  return globalThis.__pmKokoro;
}

/** One voice job at a time: the model shares the CPU with the local LLM. */
function queued<T>(job: () => Promise<T>): Promise<T> {
  const run = (globalThis.__pmVoiceQueue ?? Promise.resolve()).then(job, job);
  globalThis.__pmVoiceQueue = run.catch(() => {});
  return run;
}

/** Split narration into sentences (keeps "3.2", "e.g." and "Dr." together). */
export function sentences(text: string): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const out: string[] = [];
  // a sentence ends at . ! ? … followed by a space or the end; one followed by more text ("4.8", "e.g.") is inside it
  const re = /(?:[^.!?…]|[.!?…](?=\S))+(?:[.!?…]+(?=\s|$)|$)/g;
  for (const m of clean.matchAll(re)) {
    const s = m[0].trim();
    if (!s) continue;
    const prev = out[out.length - 1];
    // a fragment like "e.g." or "Dr." belongs to the next words
    if (prev && /\b(?:e\.g|i\.e|etc|vs|Dr|Mr|Mrs|Ms|St|No)\.$/i.test(prev)) out[out.length - 1] = `${prev} ${s}`;
    else out.push(s);
  }
  return out;
}

async function toMp3(samples: Float32Array): Promise<Buffer> {
  // the package's CommonJS build exports nothing: import() picks its ES module build
  const { Mp3Encoder } = await import("@breezystack/lamejs");
  const enc = new Mp3Encoder(1, SAMPLE_RATE, MP3_KBPS);
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  const parts: Uint8Array[] = [];
  const BLOCK = 1152 * 16;
  for (let i = 0; i < pcm.length; i += BLOCK) {
    const out = enc.encodeBuffer(pcm.subarray(i, i + BLOCK));
    if (out.length) parts.push(out);
  }
  const end = enc.flush();
  if (end.length) parts.push(end);
  return Buffer.concat(parts.map((p) => Buffer.from(p.buffer, p.byteOffset, p.length)));
}

export interface Speech {
  mp3: Buffer;
  duration: number;
  captions: SlideVoice["captions"];
}

/** Speak `text` with a Kokoro voice: MP3 audio, its length and one caption per sentence. */
export function speak(text: string, voice: string, speed = 1): Promise<Speech> {
  return queued(async () => {
    const tts = await engine();
    return speakSentences(text, async (s) => (await tts.generate(s, { voice: voice as GenerateOptions["voice"], speed })).audio as Float32Array);
  });
}

/**
 * Speak `text` one sentence at a time with `say` (samples at 24 kHz, mono), up to `parallel` sentences at once; the
 * sentences are joined with a short pause, each one's caption timed to it, and the whole encoded to MP3.
 */
export async function speakSentences(text: string, say: (sentence: string) => Promise<Float32Array>, parallel = 1): Promise<Speech> {
  const parts = sentences(text);
  if (!parts.length) throw new Error("There is no narration to speak.");
  const spoken: Float32Array[] = new Array(parts.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < parts.length; i = next++) spoken[i] = await say(parts[i]);
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(parallel, parts.length)) }, worker));
  const chunks: Float32Array[] = [];
  const captions: SlideVoice["captions"] = [];
  const gap = new Float32Array(Math.round(GAP * SAMPLE_RATE));
  let t = 0;
  for (const [i, s] of parts.entries()) {
    const d = spoken[i].length / SAMPLE_RATE;
    captions.push({ text: s, start: round(t), end: round(t + d) });
    chunks.push(spoken[i]);
    t += d;
    if (i < parts.length - 1) {
      chunks.push(gap);
      t += GAP;
    }
  }
  const all = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.length;
  }
  return { mp3: await toMp3(all), duration: round(t), captions };
}

const FFMPEG = () => process.env.FFMPEG_PATH?.trim() || "ffmpeg";
/** quieter than this at the start and end of a recording is silence (trimmed: the sentences get the same pause) */
const SILENCE = "-50dB";

/**
 * An audio file (e.g. an ElevenLabs MP3) as samples like Kokoro's: mono, 24 kHz, the silence at both ends trimmed and
 * played at `speed` (ffmpeg's atempo keeps the pitch).
 */
export function decodeSpeech(audio: Buffer, speed = 1): Promise<Float32Array> {
  const trim = `silenceremove=start_periods=1:start_threshold=${SILENCE}`;
  const filters = [trim, "areverse", trim, "areverse", ...(speed !== 1 ? [`atempo=${speed}`] : [])].join(",");
  return new Promise((resolve, reject) => {
    const ff = spawn(FFMPEG(), ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-af", filters, "-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "f32le", "pipe:1"]);
    const out: Buffer[] = [];
    let err = "";
    const timer = setTimeout(() => ff.kill("SIGKILL"), 60_000);
    ff.stdout.on("data", (b: Buffer) => out.push(b));
    ff.stderr.on("data", (b: Buffer) => (err += b.toString()));
    ff.on("error", (e) => {
      clearTimeout(timer);
      reject(new Error(`ffmpeg couldn't run (${e.message}): install it or set FFMPEG_PATH`));
    });
    ff.on("close", (code) => {
      clearTimeout(timer);
      const all = Buffer.concat(out);
      if (code !== 0 || !all.length) return reject(new Error(`The recording couldn't be read${err.trim() ? `: ${err.trim().split("\n").pop()}` : ""}`));
      // a copy on its own aligned buffer (Buffer.concat's may start at any byte)
      const samples = new Float32Array(Math.floor(all.length / 4));
      Buffer.from(samples.buffer).set(all.subarray(0, samples.length * 4));
      resolve(samples);
    });
    // a closed pipe (ffmpeg gave up early) is reported by "close"
    ff.stdin.on("error", () => {});
    ff.stdin.end(audio);
  });
}

const round = (s: number) => Math.round(s * 100) / 100;

/** Load the model ahead of time (e.g. when voiceover is switched on), so the first slide doesn't wait for it. */
export function warmUp() {
  engine().catch(() => {});
}
