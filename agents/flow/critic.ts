import type { MediaKind, MediaResult } from "@agents/generators/common";

/**
 * Critic (helper agent, architecture diagram ⑥) — technical checks on every generated take before it reaches the user:
 * the file is really an image / video of the requested kind, not empty or truncated, and a clip has a length.
 * A failed take is regenerated (up to 2 retries, in agents/actions.ts → generateMedia).
 *
 * Not yet: a vision model that judges prompt adherence, consistency across shots and artefacts (planned: Qwen2.5-VL in
 * llama.cpp, or Claude). That check plugs in here.
 */

export type Verdict = { ok: true } | { ok: false; reason: string };

const MIN_BYTES: Record<MediaKind, number> = { image: 2_000, video: 5_000 };

function sniff(b: Buffer): { kind: MediaKind; mime: string } | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { kind: "image", mime: "image/png" };
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { kind: "image", mime: "image/jpeg" };
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return { kind: "image", mime: "image/webp" };
  if (/^GIF8[79]a$/.test(b.subarray(0, 6).toString("latin1"))) return { kind: "image", mime: "image/gif" };
  if (b.length >= 4 && b.readUInt32BE(0) === 0x1a45dfa3) return { kind: "video", mime: "video/webm" };
  const box = b.subarray(4, 8).toString("latin1");
  if (box === "ftyp") return { kind: "video", mime: b.subarray(8, 12).toString("latin1") === "qt  " ? "video/quicktime" : "video/mp4" };
  return null;
}

export function checkTake(r: MediaResult, want: MediaKind): Verdict {
  if (!r.data?.length || r.data.length < MIN_BYTES[want]) return { ok: false, reason: `the ${want} file is empty or truncated (${r.data?.length ?? 0} bytes)` };
  const real = sniff(r.data);
  if (!real) return { ok: false, reason: `the file is not a readable ${want}` };
  if (real.kind !== want) return { ok: false, reason: `asked for ${want === "image" ? "an image" : "a video"} but got ${real.kind === "image" ? "an image" : "a video"}` };
  if (want === "video" && !(Number(r.seconds) > 0)) return { ok: false, reason: "the clip has no length" };
  return { ok: true };
}
