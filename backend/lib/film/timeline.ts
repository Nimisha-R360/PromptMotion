import type { FilmAspect } from "./types";

/**
 * The final edit of an AI film, worked out before ffmpeg runs (no files touched here, so it can be tested): where
 * each clip starts, how long it plays, where its narration starts, the captions, and the ffmpeg filter that joins it
 * all together.
 */

export interface TimelineShot {
  /** the clip's length, seconds */
  clip: number;
  /** the narration's length (0 = none) */
  voice: number;
  /** narration text, for the captions */
  narration: string;
  /** how loud the clip's own sound track is (0 = left out; 1 = full, e.g. it carries the characters' voices) */
  clipVolume: number;
}

export interface TimelineEntry {
  start: number;
  /** how long the shot plays: its clip, held on the last picture when the narration is longer */
  duration: number;
  /** seconds the last picture is held */
  hold: number;
  voiceAt: number;
}

/**
 * How loud a clip's own sound is in the film: it carries the voices when characters speak (full); otherwise, when the
 * film keeps clip sound, full on its own and quiet under narration.
 */
export function clipVolume(o: { dialogue: boolean; narration: boolean; clipSound: boolean; hasAudio: boolean }): number {
  if (!o.hasAudio) return 0;
  if (o.dialogue) return 1;
  if (!o.clipSound) return 0;
  return o.narration ? 0.25 : 1;
}

/** the narration starts this long after its shot does, and the shot lasts at least this long after it ends */
export const VOICE_LEAD = 0.3;
export const VOICE_TAIL = 0.4;

export function timeline(shots: TimelineShot[]): { entries: TimelineEntry[]; total: number } {
  let t = 0;
  const entries = shots.map((s) => {
    const duration = Math.max(s.clip, s.voice > 0 ? VOICE_LEAD + s.voice + VOICE_TAIL : 0);
    const e = { start: t, duration, hold: Math.max(0, duration - s.clip), voiceAt: t + VOICE_LEAD };
    t += duration;
    return e;
  });
  return { entries, total: t };
}

export const frameSize = (aspect: FilmAspect) => (aspect === "9:16" ? { w: 720, h: 1280 } : { w: 1280, h: 720 });

const ts = (s: number) => {
  const ms = Math.max(0, Math.round(s * 1000));
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(Math.floor(ms / 3_600_000))}:${p(Math.floor(ms / 60_000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};

/** split narration into caption lines: sentences, long ones cut at a comma or into halves */
export function captionLines(text: string, maxChars = 70): string[] {
  const sentences = text.replace(/\s+/g, " ").trim().match(/[^.!?]+[.!?]*["')\]]*/g) ?? [];
  const out: string[] = [];
  const push = (s: string) => {
    s = s.trim();
    if (!s) return;
    if (s.length <= maxChars) return void out.push(s);
    const comma = s.lastIndexOf(", ", Math.floor(s.length * 0.65));
    const cut = comma > s.length * 0.3 ? comma + 1 : s.lastIndexOf(" ", Math.floor(s.length / 2));
    if (cut <= 0) return void out.push(s);
    push(s.slice(0, cut));
    push(s.slice(cut));
  };
  sentences.forEach(push);
  return out;
}

/** captions (SRT): each shot's narration, timed across its voice by length of text */
export function captionsSrt(shots: TimelineShot[], entries: TimelineEntry[]): string {
  const cues: string[] = [];
  shots.forEach((s, i) => {
    if (!s.voice || !s.narration.trim()) return;
    const lines = captionLines(s.narration);
    const chars = lines.reduce((n, l) => n + l.length, 0) || 1;
    let t = entries[i].voiceAt;
    for (const line of lines) {
      const d = (s.voice * line.length) / chars;
      cues.push(`${cues.length + 1}\n${ts(t)} --> ${ts(t + d)}\n${line}\n`);
      t += d;
    }
  });
  return cues.join("\n");
}

const n3 = (x: number) => Math.max(0, x).toFixed(3);

/**
 * ffmpeg's filter graph: inputs 0…n-1 are the clips, n… the voices (one per shot that has one, in shot order).
 * Picture: each clip scaled/cropped to the frame, 30 fps, held on its last picture if needed, joined, captions,
 * fades. Sound: the voices at their places and the clips' own sound at each shot's volume, mixed.
 */
export function filterGraph(o: { shots: TimelineShot[]; entries: TimelineEntry[]; total: number; aspect: FilmAspect; captions: string | null }): { filter: string; audio: boolean } {
  const { w, h } = frameSize(o.aspect);
  const n = o.shots.length;
  const parts: string[] = [];
  o.shots.forEach((s, i) => {
    const e = o.entries[i];
    parts.push(
      `[${i}:v]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,fps=30,format=yuv420p,trim=duration=${n3(s.clip)},setpts=PTS-STARTPTS${e.hold > 0.02 ? `,tpad=stop_mode=clone:stop_duration=${n3(e.hold)}` : ""}[v${i}]`,
    );
  });
  const fadeOut = Math.max(0, o.total - 0.5);
  parts.push(`${o.shots.map((_, i) => `[v${i}]`).join("")}concat=n=${n}:v=1:a=0[vc]`);
  parts.push(`[vc]${o.captions ? `subtitles=${o.captions}:force_style='${captionStyle(o.aspect)}',` : ""}fade=t=in:st=0:d=0.4,fade=t=out:st=${n3(fadeOut)}:d=0.5[vout]`);

  const sounds: string[] = [];
  let v = n;
  o.shots.forEach((s, i) => {
    if (s.voice > 0) {
      parts.push(`[${v}:a]aformat=channel_layouts=mono,pan=stereo|c0=c0|c1=c0,adelay=${Math.round(o.entries[i].voiceAt * 1000)}:all=1[a${i}]`);
      sounds.push(`[a${i}]`);
      v++;
    }
  });
  o.shots.forEach((s, i) => {
    if (!(s.clipVolume > 0)) return;
    parts.push(`[${i}:a]atrim=0:${n3(s.clip)},asetpts=PTS-STARTPTS,aformat=channel_layouts=stereo,volume=${Math.round(s.clipVolume * 100) / 100},adelay=${Math.round(o.entries[i].start * 1000)}:all=1[c${i}]`);
    sounds.push(`[c${i}]`);
  });
  if (sounds.length) {
    const mix = sounds.length > 1 ? `${sounds.join("")}amix=inputs=${sounds.length}:normalize=0` : `${sounds[0]}anull`;
    parts.push(`${mix},apad,atrim=0:${n3(o.total)},afade=t=out:st=${n3(fadeOut)}:d=0.5,aformat=sample_rates=48000:channel_layouts=stereo[aout]`);
  }
  return { filter: parts.join(";"), audio: sounds.length > 0 };
}

/** readable captions: white with a dark outline, near the bottom; smaller on a vertical video (it's narrower) */
const captionStyle = (aspect: FilmAspect) =>
  `FontName=DejaVu Sans,FontSize=${aspect === "9:16" ? 11 : 15},PrimaryColour=&H00FFFFFF,OutlineColour=&H80000000,BorderStyle=1,Outline=1.6,Shadow=0.5,MarginV=${aspect === "9:16" ? 40 : 18},Alignment=2`;
