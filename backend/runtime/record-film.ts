// Recording mode (VideoSpec.record): background videos and video clips drawn frame by frame onto a canvas.
//
// A <video> jumps to an exact frame by decoding from the keyframe before it, and stock clips have a keyframe only
// every 2 to 10 seconds: about half a second per picture. Here each clip is decoded in order instead (WebCodecs,
// through mediabunny), about 10 ms per picture, and the frame shown is exactly the one for that moment.
// A clip the browser can't decode this way falls back to a hidden <video>, moved to each picture's time.
import { BlobSource, Input, MATROSKA, MP4, QTFF, VideoSampleSink, WEBM, type VideoSample } from "mediabunny";

export interface Film {
  /** draw the frame shown `t` seconds into the slide (a clip shorter than the slide loops) */
  show(t: number): void;
}

export interface FilmLibrary {
  /** a clip drawn onto `canvas` (sized like the element it replaces) */
  open(src: string, canvas: HTMLCanvasElement): Film;
  /** resolves when every frame asked for has been drawn; `late`: the clips still drawing when it gave up */
  settled(maxMs: number, sleep: (ms: number) => Promise<unknown>): Promise<string[]>;
}

declare global {
  interface Window {
    __PM_FILMS__?: FilmLibrary;
  }
}

/** decoding forward further than this is slower than starting again from the keyframe before the new time */
const RESTART_AHEAD_S = 2;
/** a clip not shown for this many pictures lets go of its decoder (its slide is over) */
const IDLE_PICTURES = 90;

/** draw `w`×`h` source pixels so they cover the canvas (like object-fit: cover) */
function cover(ctx: CanvasRenderingContext2D, src: CanvasImageSource, w: number, h: number) {
  const c = ctx.canvas;
  const k = Math.max(c.width / w, c.height / h);
  ctx.drawImage(src, (c.width - w * k) / 2, (c.height - h * k) / 2, w * k, h * k);
}

class Clip implements Film {
  private duration = NaN;
  private sink?: VideoSampleSink;
  private fallback?: HTMLVideoElement;
  private frames?: AsyncGenerator<VideoSample, void, unknown>;
  private current: VideoSample | null = null;
  private next: VideoSample | null = null;
  private queue: Promise<void> = Promise.resolve();
  private readonly ready: Promise<void>;
  /** frames asked for and not drawn yet */
  pending = 0;
  lastShown = 0;

  constructor(
    readonly src: string,
    private readonly canvas: HTMLCanvasElement,
  ) {
    this.ready = this.open();
  }

  private async open() {
    try {
      const blob = await (await fetch(this.src)).blob();
      const input = new Input({ source: new BlobSource(blob), formats: [MP4, QTFF, WEBM, MATROSKA] });
      const track = await input.getPrimaryVideoTrack();
      if (!track || !(await track.canDecode())) throw new Error("this browser can't decode the clip");
      this.duration = await input.computeDuration([track]);
      this.sink = new VideoSampleSink(track);
    } catch (e) {
      await this.useVideoElement(e);
    }
  }

  /** decoding doesn't work for this clip: a hidden <video> moved to each picture's time instead (slower) */
  private async useVideoElement(why: unknown) {
    console.warn("[prompt-motion] recording: decoding a clip failed, using a video element instead", this.src.slice(0, 80), String(why));
    const v = document.createElement("video");
    Object.assign(v, { src: this.src, muted: true, playsInline: true, preload: "auto" });
    await new Promise((r) => {
      v.addEventListener("loadeddata", r, { once: true });
      v.addEventListener("error", r, { once: true });
    });
    if (!Number.isFinite(this.duration)) this.duration = v.duration;
    this.fallback = v;
  }

  show(t: number) {
    this.pending++;
    this.queue = this.queue
      .then(() => this.draw(t))
      .catch((e) => console.warn("[prompt-motion] recording: a clip frame failed", this.src.slice(0, 80), String(e)))
      .finally(() => this.pending--);
  }

  /** what show() is still doing */
  done() {
    return this.queue;
  }

  /** the slide is over: free the decoder (it starts again if the clip is shown again) */
  rest() {
    this.queue = this.queue.then(() => this.stop());
  }

  private async stop() {
    const frames = this.frames;
    this.frames = undefined;
    this.current?.close();
    this.next?.close();
    this.current = this.next = null;
    // a decoder that failed may fail again while closing
    await frames?.return().catch(() => {});
  }

  private canvasContext() {
    const c = this.canvas;
    const w = Math.max(1, Math.round(c.clientWidth));
    const h = Math.max(1, Math.round(c.clientHeight));
    if (c.width !== w || c.height !== h) Object.assign(c, { width: w, height: h });
    return c.getContext("2d")!;
  }

  private async draw(t: number) {
    await this.ready;
    const d = this.duration;
    const at = Number.isFinite(d) && d > 0 ? Math.max(0, t) % d : Math.max(0, t);
    if (!this.fallback) {
      const sample = await this.decoded(at);
      if (sample) sample.drawWithFit(this.canvasContext(), { fit: "cover" });
      if (!this.fallback) return;
    }
    const v = this.fallback!;
    if (v.error || !v.videoWidth) return;
    if (Math.abs(v.currentTime - at) > 0.001) {
      const seeked = new Promise((r) => v.addEventListener("seeked", r, { once: true }));
      v.currentTime = at;
      await seeked;
    }
    cover(this.canvasContext(), v, v.videoWidth, v.videoHeight);
  }

  /** the decoded frame at `t`. A decoding error starts again from the keyframe before `t`; a second one switches the
   * clip to a <video> (null) */
  private async decoded(t: number) {
    try {
      return await this.sampleAt(t);
    } catch {
      await this.stop();
    }
    try {
      return await this.sampleAt(t);
    } catch (e) {
      await this.stop();
      await this.useVideoElement(e);
      return null;
    }
  }

  /** the frame on screen at `t`: decoding on from the last one, or starting again for a jump */
  private async sampleAt(t: number) {
    const cur = this.current;
    if (!this.frames || !cur || t < cur.timestamp - 1e-6 || t > cur.timestamp + RESTART_AHEAD_S) {
      await this.stop();
      this.frames = this.sink!.samples(t);
      this.current = (await this.frames.next()).value ?? null;
      this.next = this.current ? ((await this.frames.next()).value ?? null) : null;
    }
    while (this.next && this.next.timestamp <= t + 1e-6) {
      this.current?.close();
      this.current = this.next;
      // cleared first: if decoding the next one fails, `next` mustn't still be `current` (it would be closed twice)
      this.next = null;
      this.next = (await this.frames!.next()).value ?? null;
    }
    return this.current;
  }
}

function library(): FilmLibrary {
  const clips: Clip[] = [];
  let pictures = 0;
  return {
    open(src, canvas) {
      const clip = new Clip(src, canvas);
      clips.push(clip);
      return {
        show(t) {
          clip.lastShown = pictures;
          clip.show(t);
        },
      };
    },
    async settled(maxMs, sleep) {
      pictures++;
      for (const c of clips) if (c.lastShown === pictures - IDLE_PICTURES) c.rest();
      const all = Promise.all(clips.map((c) => c.done()));
      if ((await Promise.race([all, sleep(maxMs).then(() => "late")])) !== "late") return [];
      return clips.filter((c) => c.pending > 0).map((c) => `clip ${c.src.slice(0, 80)}`);
    },
  };
}

window.__PM_FILMS__ ??= library();
