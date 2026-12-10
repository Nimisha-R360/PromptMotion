// Recording mode (VideoSpec.record): what the MP4 recorder uses to take the video one picture at a time.
// In the page as `window.PromptMotion.record`; the frame clock (runtime/clock.ts) is inlined before everything else.
// types only: the frame clock and the clip drawing are their own scripts in the page (runtime/record-page.ts)
import type { FrameClock } from "./clock";
import type { Player } from "./player";
import type { FilmLibrary } from "./record-film";

export interface Recorder {
  /** the video's length in seconds */
  total: number;
  /** stage size in pixels (the recorder's window should be this size) */
  width: number;
  height: number;
  /** each slide's voiceover and where it starts in the video, for the sound track */
  voices: { slide: number; src: string; at: number; duration: number }[];
  /** full-frame clips with their own sound (AI film shots): where each starts and how long its slide shows it */
  clips: { slide: number; src: string; at: number; duration: number }[];
  /**
   * Show the video `t` seconds in, then wait until background videos, pictures and fonts have caught up and the page
   * has drawn it. Call it with increasing times (the frame clock only moves forward). Resolves with what wasn't ready
   * in time (empty when the picture is complete).
   */
  frame(t: number): Promise<string[]>;
}

/** the longest a picture waits for a video, a picture or fonts (the first frames of a slide may still be loading) */
const MEDIA_WAIT_MS = 15_000;
/** the longest a picture waits for a seeked video to show its new frame */
const VIDEO_FRAME_WAIT_MS = 500;

export function createRecorder(player: Player): Recorder {
  const clock: FrameClock | undefined = window.__PM_CLOCK__;
  const later = clock?.real.setTimeout ?? ((fn: () => void, ms?: number) => window.setTimeout(fn, ms));
  const raf = clock?.real.requestAnimationFrame ?? ((cb: FrameRequestCallback) => window.requestAnimationFrame(cb));
  const sleep = (ms: number) => new Promise<"late">((r) => later(() => r("late"), ms));
  /** the page has drawn a frame (or a moment has passed, if it isn't drawing) */
  const painted = () => new Promise<void>((r) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      r();
    };
    raf(() => finish());
    later(finish, 250);
  });
  /** inside a slide that's on screen now (hidden slides keep their media until they're shown) */
  const shown = (el: Element) => {
    const scene = el.closest<HTMLElement>(".pm-scene");
    return !scene || scene.style.visibility !== "hidden";
  };
  const once = (el: EventTarget, events: string[]) =>
    new Promise<void>((r) => {
      const done = () => {
        events.forEach((e) => el.removeEventListener(e, done));
        r();
      };
      events.forEach((e) => el.addEventListener(e, done));
    });

  /** videos, pictures and fonts on screen: wait until each has what this picture needs */
  async function settle(): Promise<string[]> {
    // background videos and clips, drawn frame by frame (runtime/record-film.ts)
    const library: FilmLibrary | undefined = window.__PM_FILMS__;
    const films = library?.settled(MEDIA_WAIT_MS, sleep) ?? Promise.resolve([]);
    const [late, more] = await Promise.all([films, elements()]);
    return [...late, ...more];
  }

  /** <video> elements (inside components), pictures and fonts */
  async function elements(): Promise<string[]> {
    const waits: { what: string; done: Promise<unknown> }[] = [];
    const seeked: HTMLVideoElement[] = [];
    document.querySelectorAll("video").forEach((v) => {
      if (v.error || !shown(v)) return;
      const what = `video ${v.currentSrc.slice(0, 80)}`;
      if (v.seeking) {
        seeked.push(v);
        waits.push({ what, done: once(v, ["seeked", "error"]) });
      } else if (v.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) waits.push({ what, done: once(v, ["loadeddata", "error"]) });
    });
    for (const img of Array.from(document.images))
      if (!img.complete && shown(img)) waits.push({ what: `picture ${img.currentSrc.slice(0, 80)}`, done: img.decode().catch(() => undefined) });
    if (document.fonts?.status === "loading") waits.push({ what: "fonts", done: document.fonts.ready });
    if (!waits.length) return [];
    const late = new Set(waits.map((w) => w.what));
    const all = Promise.all(waits.map((w) => w.done.then(() => late.delete(w.what))));
    if ((await Promise.race([all, sleep(MEDIA_WAIT_MS)])) !== "late") late.clear();
    // a seeked video draws its new frame a moment later
    await Promise.all(
      seeked
        .filter((v) => !v.seeking && typeof v.requestVideoFrameCallback === "function")
        .map((v) => Promise.race([new Promise((r) => v.requestVideoFrameCallback(() => r(undefined))), sleep(VIDEO_FRAME_WAIT_MS)])),
    );
    return [...late];
  }

  let last: number | undefined;
  return {
    total: player.total,
    width: player.portrait ? 1080 : 1920,
    height: player.portrait ? 1920 : 1080,
    voices: player.scenes.flatMap((sc, slide) => (sc.voice ? [{ slide, src: sc.voice.audio.src, at: sc.start + sc.voice.start, duration: sc.voice.duration }] : [])),
    // until the next slide starts (its transition overlaps the end of this one), as the picture shows it
    clips: player.scenes.flatMap((sc, slide) => (sc.clipSound ? [{ slide, src: sc.clipSound, at: sc.start, duration: (player.scenes[slide + 1]?.start ?? sc.end) - sc.start }] : [])),
    async frame(t: number) {
      const at = Math.min(player.total, Math.max(0, Number(t) || 0));
      // effects on their own clock move by the same time as the video
      clock?.advance(last == null ? 0 : Math.max(0, at - last) * 1000);
      last = Math.max(last ?? 0, at);
      player.seek(at);
      const late = await settle();
      // components draw in their own time (React commits, effects run): two frames, then whatever started is held
      await painted();
      await painted();
      clock?.sweep();
      return late;
    },
  };
}
