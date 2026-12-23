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
  /**
   * The input its sound is read from: a second copy of the clip (picture and sound read from one input stall ffmpeg's
   * filter graph when the picture waits at a dissolve). The clip's own input when not given.
   */
  sound?: number;
  /** the input is a still picture (one of the brand's app screens): shown whole over a blurred copy, slowly zooming */
  still?: boolean;
  /** words shown over the shot ("" = none) */
  onScreen?: string;
  /** one of the app's animated graphics: the cuts into and out of it dissolve (DISSOLVE) */
  graphic?: boolean;
}

/** the length of the dissolve at a cut into or out of a graphic shot; every shot still starts at its own time */
export const DISSOLVE = 0.4;

/** the end screen after the last shot: the brand's colour, its logo (an input's index) and a line of words */
export interface EndCard {
  seconds: number;
  /** "#RRGGBB" */
  color: string;
  logo: number | null;
}

/** background music: an input's index (looped and cut to the film's length) and how loud it plays */
export interface Music {
  input: number;
  volume: number;
}

/** how long the end screen stays */
export { END_CARD_SECONDS } from "./types";

export interface TimelineEntry {
  start: number;
  /** how long the shot plays: its clip, held on the last picture when the narration is longer */
  duration: number;
  /** seconds the last picture is held */
  hold: number;
  /** how much slower the clip plays (1: as made): a filmed clip a little shorter than its voice-over is slowed instead of frozen */
  stretch: number;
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

/** the most a filmed clip is slowed to last as long as its voice-over (slower looks like slow motion; the rest is held) */
export const MAX_STRETCH = 1.5;

export function timeline(shots: TimelineShot[]): { entries: TimelineEntry[]; total: number } {
  let t = 0;
  const entries = shots.map((s) => {
    const duration = Math.max(s.clip, s.voice > 0 ? VOICE_LEAD + s.voice + VOICE_TAIL : 0);
    // a frozen last picture looks broken in a filmed shot: it plays a little slower instead (not a still or a graphic,
    // which end on a still picture anyway, and not a clip whose own sound is the soundtrack: voices and lips would
    // drift; its quiet background sound under a voice-over is slowed with it)
    const slow = !s.still && !s.graphic && !(s.clipVolume >= 1) && duration > s.clip + 0.02;
    const stretch = slow ? Math.round(Math.min(MAX_STRETCH, duration / s.clip) * 1000) / 1000 : 1;
    const e = { start: t, duration, hold: Math.max(0, duration - s.clip * stretch), stretch, voiceAt: t + VOICE_LEAD };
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

/** each shot's narration as caption lines, timed across its voice by length of text */
function captionCues(shots: TimelineShot[], entries: TimelineEntry[]): { start: number; end: number; text: string }[] {
  const cues: { start: number; end: number; text: string }[] = [];
  shots.forEach((s, i) => {
    if (!s.voice || !s.narration.trim()) return;
    const lines = captionLines(s.narration);
    const chars = lines.reduce((n, l) => n + l.length, 0) || 1;
    let t = entries[i].voiceAt;
    for (const line of lines) {
      const d = (s.voice * line.length) / chars;
      cues.push({ start: t, end: t + d, text: line });
      t += d;
    }
  });
  return cues;
}

/** captions (SRT): each shot's narration, timed across its voice by length of text */
export function captionsSrt(shots: TimelineShot[], entries: TimelineEntry[]): string {
  return captionCues(shots, entries)
    .map((c, i) => `${i + 1}\n${ts(c.start)} --> ${ts(c.end)}\n${c.text}\n`)
    .join("\n");
}

// ───────────── the words the app adds over the film (one styled subtitle file) ─────────────

/** ASS time: H:MM:SS.cc */
const assTime = (s: number) => {
  const cs = Math.max(0, Math.round(s * 100));
  const p = (n: number) => String(n).padStart(2, "0");
  return `${Math.floor(cs / 360_000)}:${p(Math.floor(cs / 6000) % 60)}:${p(Math.floor(cs / 100) % 60)}.${p(cs % 100)}`;
};
/** words as plain ASS text: braces and backslashes would start styling */
const assText = (t: string) => t.replace(/[{}]/g, "").replace(/\\/g, "/").replace(/\s+/g, " ").trim();

/** "#RRGGBB" and how see-through (0 solid … 255 clear) → ASS "&HAABBGGRR" */
export function assColor(hex: string, alpha = 0): string {
  const c = /^#?([0-9a-f]{6})$/i.exec(hex)?.[1] ?? "000000";
  const h2 = (n: number) => n.toString(16).toUpperCase().padStart(2, "0");
  return `&H${h2(alpha)}${c.slice(4, 6)}${c.slice(2, 4)}${c.slice(0, 2)}`.toUpperCase();
}
/** dark words on a light colour, white on a dark one */
export function textOn(hex: string): string {
  const c = /^#?([0-9a-f]{6})$/i.exec(hex)?.[1] ?? "000000";
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.6 ? "#111111" : "#FFFFFF";
}

export interface OverlayEnd {
  start: number;
  seconds: number;
  /** the closing line ("" = none) */
  line: string;
  /** the brand's name, written large when there's no logo */
  name: string;
  logo: boolean;
  /** the end screen's colour */
  color: string;
}

/**
 * All the words the app adds over the film, as one ASS subtitle file (sizes in the film's own pixels): each shot's
 * on-screen words at the top in a box of the brand's colour, the captions at the bottom, the small print in a corner,
 * and the end screen's words. Spelled exactly as written, unlike words drawn by an image model. null: no words.
 */
export function overlayAss(o: {
  aspect: FilmAspect;
  shots: TimelineShot[];
  entries: TimelineEntry[];
  total: number;
  captions: boolean;
  note: string;
  endCard: OverlayEnd | null;
  /** the brand's main colour (the on-screen words' box); null: dark grey */
  color: string | null;
}): string | null {
  const { w, h } = frameSize(o.aspect);
  const tall = o.aspect === "9:16";
  const box = o.color ?? "#000000";
  const boxText = o.color ? textOn(o.color) : "#FFFFFF";
  const endText = o.endCard ? textOn(o.endCard.color) : "#FFFFFF";
  const events: string[] = [];
  const add = (start: number, end: number, style: string, text: string) => {
    if (end - start > 0.05 && text) events.push(`Dialogue: 0,${assTime(start)},${assTime(end)},${style},,0,0,0,,${text}`);
  };
  o.shots.forEach((s, i) => {
    const e = o.entries[i];
    if (s.onScreen?.trim()) add(e.start + 0.3, e.start + e.duration - 0.2, "Headline", `{\\fad(250,250)}${assText(s.onScreen)}`);
  });
  if (o.captions) for (const c of captionCues(o.shots, o.entries)) add(c.start, c.end, "Caption", assText(c.text));
  if (o.note.trim()) add(0, o.endCard ? o.endCard.start : o.total, "Note", assText(o.note));
  if (o.endCard) {
    const { start, seconds, line, name, logo } = o.endCard;
    if (!logo && name.trim()) add(start, start + seconds, "EndTitle", `{\\fad(300,0)\\pos(${w / 2},${Math.round(h * 0.42)})}${assText(name)}`);
    if (line.trim()) add(start + 0.2, start + seconds, "EndLine", `{\\fad(300,0)\\pos(${w / 2},${Math.round(h * (logo ? 0.66 : 0.56))})}${assText(line)}`);
  }
  if (!events.length) return null;
  const font = "DejaVu Sans";
  const style = (name: string, size: number, colour: string, outline: string, bold: boolean, border: number, outlineSize: number, align: number, ml: number, mr: number, mv: number) =>
    `Style: ${name},${font},${size},${colour},${colour},${outline},&H80000000,${bold ? -1 : 0},0,0,0,100,100,0,0,${border},${outlineSize},0,${align},${ml},${mr},${mv},1`;
  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${w}`,
    `PlayResY: ${h}`,
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    style("Caption", tall ? 44 : 36, assColor("#FFFFFF"), assColor("#000000", 0x60), false, 1, 3, 2, 60, 60, tall ? 180 : 45),
    // the box: BorderStyle 3 draws an opaque box in the outline colour, as wide as the words plus the outline size
    style("Headline", tall ? 54 : 50, assColor(boxText), assColor(box, o.color ? 0x10 : 0x50), true, 3, 16, 8, 70, 70, tall ? 200 : 56),
    style("Note", tall ? 26 : 22, assColor("#FFFFFF", 0x20), assColor("#000000", 0x60), false, 1, 1.5, 7, 28, 28, tall ? 90 : 18),
    style("EndTitle", tall ? 64 : 68, assColor(endText), assColor("#000000", 0xff), true, 1, 0, 5, 60, 60, 0),
    style("EndLine", tall ? 48 : 44, assColor(endText), assColor("#000000", 0xff), true, 1, 0, 5, 60, 60, 0),
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...events,
    "",
  ].join("\n");
}

const n3 = (x: number) => Math.max(0, x).toFixed(3);

/**
 * ffmpeg's filter graph: inputs 0…n-1 are the clips (or still pictures), n… the voices (one per shot that has one, in
 * shot order), then the end screen's logo and the music when there are. `total`: the whole film, end screen included.
 * Picture: each clip scaled/cropped to the frame, 30 fps, held on its last picture if needed; a still shown whole over
 * a blurred copy of itself, slowly zooming; the end screen; joined, the words over it (captions, or `styled`: a
 * subtitle file with its own styles), fades. Sound: the voices at their places, the clips' own sound at each shot's
 * volume and the music, mixed.
 */
export function filterGraph(o: {
  shots: TimelineShot[];
  entries: TimelineEntry[];
  total: number;
  aspect: FilmAspect;
  captions: string | null;
  styled?: boolean;
  endCard?: EndCard | null;
  music?: Music | null;
}): { filter: string; audio: boolean } {
  const { w, h } = frameSize(o.aspect);
  const n = o.shots.length;
  const parts: string[] = [];
  o.shots.forEach((s, i) => {
    const e = o.entries[i];
    if (s.still) {
      // a screenshot is never cropped: it's shown whole, on a blurred and darkened copy of itself that fills the frame
      parts.push(`[${i}:v]split=2[sb${i}][sf${i}]`);
      parts.push(`[sb${i}]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},gblur=sigma=24,eq=brightness=-0.12,setsar=1[sbg${i}]`);
      parts.push(`[sf${i}]scale=${Math.round(w * 0.86)}:${Math.round(h * 0.86)}:force_original_aspect_ratio=decrease,setsar=1[sfg${i}]`);
      parts.push(
        `[sbg${i}][sfg${i}]overlay=(W-w)/2:(H-h)/2,scale=w='trunc(iw*(1+0.05*t/${n3(s.clip)})/2)*2':h=-2:eval=frame,crop=${w}:${h},setsar=1,fps=30,format=yuv420p,trim=duration=${n3(s.clip)},setpts=PTS-STARTPTS${e.hold > 0.02 ? `,tpad=stop_mode=clone:stop_duration=${n3(e.hold)}` : ""}[v${i}]`,
      );
      return;
    }
    const timing = e.stretch > 1 ? `trim=duration=${n3(s.clip)},setpts=${e.stretch}*(PTS-STARTPTS),fps=30,format=yuv420p` : `fps=30,format=yuv420p,trim=duration=${n3(s.clip)},setpts=PTS-STARTPTS`;
    parts.push(`[${i}:v]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,${timing}${e.hold > 0.02 ? `,tpad=stop_mode=clone:stop_duration=${n3(e.hold)}` : ""}[v${i}]`);
  });
  const segments = o.shots.map((_, i) => `[v${i}]`);
  if (o.endCard) {
    const c = o.endCard;
    parts.push(`color=c=0x${c.color.replace("#", "")}:s=${w}x${h}:r=30:d=${n3(c.seconds)},format=yuv420p,setsar=1[ecb]`);
    if (c.logo !== null) {
      // the logo, at most half the width and a third of the height, a little above the middle (the line goes below it)
      parts.push(`[${c.logo}:v]scale=${Math.round(w * 0.5)}:${Math.round(h * 0.3)}:force_original_aspect_ratio=decrease,format=rgba[ecl]`);
      parts.push(`[ecb][ecl]overlay=(W-w)/2:H*0.42-h/2:eof_action=repeat,format=yuv420p,trim=duration=${n3(c.seconds)},setpts=PTS-STARTPTS[vend]`);
    } else parts.push(`[ecb]null[vend]`);
    segments.push("[vend]");
  }
  const fadeOut = Math.max(0, o.total - 0.5);
  // a cut into or out of a graphic shot dissolves: the shot before is held DISSOLVE longer on its last picture while
  // the next fades in over it, starting exactly when it would after a plain cut (so the voices stay in place)
  const soft = segments.map((_, k) => k < segments.length - 1 && (!!o.shots[k]?.graphic || !!o.shots[k + 1]?.graphic));
  if (!soft.some(Boolean)) parts.push(`${segments.join("")}concat=n=${segments.length}:v=1:a=0[vc]`);
  else {
    const last = o.entries[n - 1];
    const starts = [...o.entries.map((e) => e.start), last.start + last.duration];
    const seg = segments.map((label, k) => {
      parts.push(`${label}${soft[k] ? `tpad=stop_mode=clone:stop_duration=${n3(DISSOLVE)},` : ""}settb=1/30[t${k}]`);
      return `[t${k}]`;
    });
    let acc = seg[0];
    for (let k = 1; k < seg.length; k++) {
      const out = k === seg.length - 1 ? "[vc]" : `[j${k}]`;
      if (soft[k - 1]) parts.push(`${acc}${seg[k]}xfade=transition=fade:duration=${n3(DISSOLVE)}:offset=${n3(starts[k])},settb=1/30${out}`);
      else parts.push(`${acc}${seg[k]}concat=n=2:v=1:a=0,settb=1/30${out}`);
      acc = out;
    }
  }
  const words = o.captions ? `subtitles=${o.captions}${o.styled ? "" : `:force_style='${captionStyle(o.aspect)}'`},` : "";
  parts.push(`[vc]${words}fade=t=in:st=0:d=0.4,fade=t=out:st=${n3(fadeOut)}:d=0.5[vout]`);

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
    const e = o.entries[i];
    // the clip's quiet background sound under a voice-over: slowed with its picture, faded in and out so it doesn't
    // stop dead at a cut (a graphic or the end screen after it has no sound of its own)
    const bed = s.clipVolume < 1;
    const len = s.clip * e.stretch;
    const shape = bed ? `${e.stretch > 1 ? `atempo=${Math.round((1 / e.stretch) * 1000) / 1000},` : ""}afade=t=in:d=0.25,afade=t=out:st=${n3(len - 0.5)}:d=0.5,` : "";
    parts.push(`[${s.sound ?? i}:a]atrim=0:${n3(s.clip)},asetpts=PTS-STARTPTS,${shape}aformat=channel_layouts=stereo,volume=${Math.round(s.clipVolume * 100) / 100},adelay=${Math.round(e.start * 1000)}:all=1[c${i}]`);
    sounds.push(`[c${i}]`);
  });
  if (o.music) {
    // looped music under everything, faded in; it ends with the film's own fade
    parts.push(`[${o.music.input}:a]aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:${n3(o.total)},asetpts=PTS-STARTPTS,volume=${Math.round(o.music.volume * 100) / 100},afade=t=in:st=0:d=1[mus]`);
    sounds.push("[mus]");
  }
  if (sounds.length) {
    const mix = sounds.length > 1 ? `${sounds.join("")}amix=inputs=${sounds.length}:normalize=0` : `${sounds[0]}anull`;
    parts.push(`${mix},apad,atrim=0:${n3(o.total)},afade=t=out:st=${n3(fadeOut)}:d=0.5,aformat=sample_rates=48000:channel_layouts=stereo[aout]`);
  }
  return { filter: parts.join(";"), audio: sounds.length > 0 };
}

/** readable captions: white with a dark outline, near the bottom; smaller on a vertical video (it's narrower) */
const captionStyle = (aspect: FilmAspect) =>
  `FontName=DejaVu Sans,FontSize=${aspect === "9:16" ? 11 : 15},PrimaryColour=&H00FFFFFF,OutlineColour=&H80000000,BorderStyle=1,Outline=1.6,Shadow=0.5,MarginV=${aspect === "9:16" ? 40 : 18},Alignment=2`;
