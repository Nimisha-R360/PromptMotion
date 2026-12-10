import "server-only";
import fs from "node:fs/promises";
import type { Recorder } from "@/runtime/record";
import { ffmpeg, type Ffmpeg } from "./ffmpeg";

/**
 * MP4 export, the sound track. Background videos play muted in the app, so the sound is the slides' voiceovers: each
 * one starts where the player starts it and stops where the player stops it (runtime/player.ts, syncVoice), and they
 * are mixed into one AAC track exactly as long as the video. A full-frame clip's own sound (an AI film shot's dialogue
 * and sound effects) is mixed in too, in stereo, from where its slide starts until the next slide starts.
 */

/** a voiceover as the recording page lists it: its audio (a data: URI or a link) and where it plays in the video */
export type PageVoice = Recorder["voices"][number];
/** a full-frame clip as the recording page lists it (its sound is used) */
export type PageClip = Recorder["clips"][number];
/** a voiceover saved for ffmpeg */
export interface Voice {
  slide: number;
  file: string;
  /** starts this many seconds into the video */
  at: number;
  /** plays this long */
  duration: number;
  /** a clip's own sound: kept in stereo (a voiceover is mono, put on both speakers) */
  stereo?: boolean;
}

const SAMPLE_RATE = 48_000;
/** the voices are made at 48 kbps mono, so this keeps everything */
const AUDIO_BITRATE = "128k";
const EXT: Record<string, string> = { "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/ogg": "ogg", "audio/webm": "webm", "audio/mp4": "m4a", "audio/aac": "aac" };

/**
 * Save each voiceover as `<prefix>.voice<n>.<ext>` and check that ffmpeg can read it. One that can't be read is left out
 * with a warning (its slide is silent, as in the player). `base`: the recording page, for links; only links to the
 * same server are followed. `track`: each file before it's written, and each ffmpeg run, so a Stop can remove/end them.
 */
export async function saveVoices(
  voices: PageVoice[],
  prefix: string,
  base: string,
  hooks: { warn: (line: string) => void; file: (path: string) => void; run: (f: Ffmpeg) => void },
): Promise<Voice[]> {
  const saved = await Promise.all(
    voices.map(async (v, i): Promise<Voice | null> => {
      try {
        const audio = await audioOf(v.src, base);
        const file = `${prefix}.voice${i + 1}.${EXT[audio.type] ?? "audio"}`;
        hooks.file(file);
        await fs.writeFile(file, audio.bytes);
        // decodes the whole file: a damaged one fails here, not after the recording
        const check = ffmpeg(["-i", file, "-f", "null", "-"]);
        hooks.run(check);
        await check.finish().catch(() => {
          throw new Error("the audio file is damaged");
        });
        return { slide: v.slide, file, at: v.at, duration: v.duration };
      } catch (e) {
        hooks.warn(`The voiceover of slide ${v.slide + 1} couldn't be read, so that slide is silent (${(e as Error).message.slice(0, 200)}).`);
        return null;
      }
    }),
  );
  return saved.filter((v): v is Voice => !!v);
}

/**
 * Save each clip as `<prefix>.clip<n>.<ext>` when it has a sound track ffmpeg can read: a clip without sound is left
 * out quietly (most clips are silent), one whose sound is damaged with a warning.
 */
export async function saveClipSounds(
  clips: PageClip[],
  prefix: string,
  base: string,
  hooks: { warn: (line: string) => void; file: (path: string) => void; run: (f: Ffmpeg) => void },
): Promise<Voice[]> {
  const saved = await Promise.all(
    clips.map(async (c, i): Promise<Voice | null> => {
      try {
        const media = await audioOf(c.src, base);
        const file = `${prefix}.clip${i + 1}.${EXT[media.type] ?? "mp4"}`;
        hooks.file(file);
        await fs.writeFile(file, media.bytes);
        // the first sound track, decoded whole: fails when there is none (a silent clip) or it is damaged
        const check = ffmpeg(["-i", file, "-map", "0:a:0", "-f", "null", "-"]);
        hooks.run(check);
        const ok = await check.finish().then(
          () => true,
          (e: Error) => {
            if (!/matches no streams|0:a:0/i.test(e.message)) hooks.warn(`The sound of slide ${c.slide + 1}'s clip couldn't be read, so it is silent in the MP4.`);
            return false;
          },
        );
        if (!ok) {
          await fs.rm(file, { force: true });
          return null;
        }
        return { slide: c.slide, file, at: c.at, duration: c.duration, stereo: true };
      } catch (e) {
        hooks.warn(`The sound of slide ${c.slide + 1}'s clip couldn't be read, so it is silent in the MP4 (${(e as Error).message.slice(0, 200)}).`);
        return null;
      }
    }),
  );
  return saved.filter((v): v is Voice => !!v);
}

async function audioOf(src: string, base: string): Promise<{ bytes: Buffer; type: string }> {
  if (src.startsWith("data:")) {
    const comma = src.indexOf(",");
    const meta = src.slice(5, comma);
    const body = src.slice(comma + 1);
    return { type: meta.split(";")[0].toLowerCase(), bytes: meta.endsWith(";base64") ? Buffer.from(body, "base64") : Buffer.from(decodeURIComponent(body)) };
  }
  const url = new URL(src, base);
  if (url.origin !== new URL(base).origin) throw new Error(`not from this server: ${url.origin}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} from ${url.pathname}`);
  return { type: (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase(), bytes: Buffer.from(await res.arrayBuffer()) };
}

/**
 * ffmpeg arguments that add the voiceovers as the sound track: `inputs` go after the video (input 0), `output` after
 * the video's own output options. No voiceovers: no sound track.
 */
export function soundArgs(voices: Voice[], seconds: number): { inputs: string[]; output: string[] } {
  if (!voices.length) return { inputs: [], output: [] };
  const s = (x: number) => Math.max(0, x).toFixed(3);
  // each voice: on both speakers at full volume, as the browser plays it (ffmpeg's own mono → stereo is 3 dB quieter;
  // the voices are mono, a stereo one is made mono first), cut where the player stops it, moved to where it starts
  // (a clip's own sound stays as it was made: stereo)
  const placed = voices.map(
    (v, i) =>
      `[${i + 1}:a]${v.stereo ? "aformat=channel_layouts=stereo" : "aformat=channel_layouts=mono,pan=stereo|c0=c0|c1=c0"},atrim=0:${s(v.duration)},asetpts=PTS-STARTPTS,adelay=${Math.round(Math.max(0, v.at) * 1000)}:all=1[v${i}]`,
  );
  // added together, not averaged (voiceovers don't overlap, and each keeps its volume), then exactly the video's length
  const mix = voices.length > 1 ? `${voices.map((_, i) => `[v${i}]`).join("")}amix=inputs=${voices.length}:normalize=0` : "[v0]anull";
  const filter = [...placed, `${mix},apad,atrim=0:${s(seconds)},aformat=sample_rates=${SAMPLE_RATE}:channel_layouts=stereo[sound]`].join(";");
  return {
    inputs: voices.flatMap((v) => ["-i", v.file]),
    output: ["-filter_complex", filter, "-map", "[sound]", "-c:a", "aac", "-b:a", AUDIO_BITRATE],
  };
}
