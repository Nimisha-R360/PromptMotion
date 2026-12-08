// The frame clock of recording mode (VideoSpec.record), bundled into runtime-dist/pm-clock.js and inlined into the
// page before every other script.
//
// Until the recorder asks for its first picture, time runs as usual (fonts, pictures and components load). From then
// on, time moves only when the recorder moves it, one frame at a time. Effects that run on their own clock instead of
// the player's (requestAnimationFrame loops, timers, CSS transitions and keyframes, Web Animations,
// performance.now() and Date.now()) then show exactly what they would show at that moment of the video, however long
// a picture takes to capture. `new Date()` is left alone: nothing animates with it.

export interface FrameClock {
  /** move time on by `ms` (the first call stops the real clock): timers due by then run, then one animation frame */
  advance(ms: number): void;
  /** hold animations that started since the last call at their start, and move them on with the frame clock */
  sweep(): void;
  /** the browser's own functions, for waiting that must not depend on the frame clock */
  real: {
    setTimeout: (fn: () => void, ms?: number) => number;
    clearTimeout: (id: number) => void;
    requestAnimationFrame: (cb: FrameRequestCallback) => number;
  };
}

declare global {
  interface Window {
    __PM_CLOCK__?: FrameClock;
  }
}

interface Timer {
  id: number;
  at: number;
  fn: (...args: unknown[]) => void;
  args: unknown[];
  every?: number;
  /** before recording: the browser's timer that runs it */
  realId?: number;
}

/** what the frame clock last set an animation to (and when the animation joined it) */
interface Held {
  from: number;
  set: number;
}

/** at most this many timer callbacks per frame (a `setInterval(fn, 0)` must not hang the page) */
const MAX_TIMERS_PER_FRAME = 10_000;

function install(): FrameClock {
  const w = window;
  const real = {
    setTimeout: w.setTimeout.bind(w),
    clearTimeout: w.clearTimeout.bind(w),
    requestAnimationFrame: w.requestAnimationFrame.bind(w),
    cancelAnimationFrame: w.cancelAnimationFrame.bind(w),
    now: performance.now.bind(performance),
  };
  const dateOffset = Date.now() - real.now();
  let frozen = false;
  /** performance.now() once recording has started */
  let now = 0;
  // every timer and animation frame gets an id of ours, so they can be handed over when recording starts
  let nextId = 0;
  const timers = new Map<number, Timer>();
  /** animation frames for the next picture */
  const frames = new Map<number, FrameRequestCallback>();
  /** before recording: animation frames the browser will run */
  const realFrames = new Map<number, { realId: number; cb: FrameRequestCallback }>();
  const held = new Map<Animation, Held>();

  const clockNow = () => (frozen ? now : real.now());
  const report = (e: unknown) => (typeof w.reportError === "function" ? w.reportError(e) : console.error(e));
  const run = (t: Timer) => {
    try {
      t.fn.apply(w, t.args);
    } catch (e) {
      report(e);
    }
  };

  Object.defineProperty(performance, "now", { configurable: true, writable: true, value: clockNow });
  Date.now = () => Math.floor(dateOffset + clockNow());

  /** before recording, a timer runs on the browser's clock */
  const startReal = (t: Timer) => {
    t.realId = real.setTimeout(() => {
      t.realId = undefined;
      if (t.every) {
        t.at += t.every;
        startReal(t);
      } else timers.delete(t.id);
      run(t);
    }, Math.max(0, t.at - real.now()));
  };
  const addTimer = (handler: TimerHandler, ms: number | undefined, args: unknown[], repeat: boolean) => {
    // code given as a string: rare, and left to the browser
    if (typeof handler !== "function") return real.setTimeout(handler, ms);
    const wait = Math.max(0, Number(ms) || 0);
    const t: Timer = { id: ++nextId, at: clockNow() + wait, fn: handler as Timer["fn"], args, every: repeat ? Math.max(1, wait) : undefined };
    timers.set(t.id, t);
    if (!frozen) startReal(t);
    return t.id;
  };
  const clear = (id: number | undefined) => {
    if (id == null) return;
    const t = timers.get(id);
    if (!t) return real.clearTimeout(id);
    if (t.realId != null) real.clearTimeout(t.realId);
    timers.delete(id);
  };
  w.setTimeout = ((handler: TimerHandler, ms?: number, ...args: unknown[]) => addTimer(handler, ms, args, false)) as typeof w.setTimeout;
  w.setInterval = ((handler: TimerHandler, ms?: number, ...args: unknown[]) => addTimer(handler, ms, args, true)) as typeof w.setInterval;
  w.clearTimeout = clear as typeof w.clearTimeout;
  w.clearInterval = clear as typeof w.clearInterval;
  w.requestAnimationFrame = (cb: FrameRequestCallback) => {
    const id = ++nextId;
    if (frozen) frames.set(id, cb);
    else {
      const realId = real.requestAnimationFrame((ts) => {
        realFrames.delete(id);
        cb(ts);
      });
      realFrames.set(id, { realId, cb });
    }
    return id;
  };
  w.cancelAnimationFrame = (id: number) => {
    frames.delete(id);
    const r = realFrames.get(id);
    if (r) real.cancelAnimationFrame(r.realId);
    realFrames.delete(id);
  };

  /** recording starts: timers and animation frames still waiting move over to the frame clock */
  const freeze = () => {
    frozen = true;
    now = real.now();
    for (const t of timers.values())
      if (t.realId != null) {
        real.clearTimeout(t.realId);
        t.realId = undefined;
      }
    for (const [id, r] of realFrames) {
      real.cancelAnimationFrame(r.realId);
      frames.set(id, r.cb);
    }
    realFrames.clear();
  };

  const sweep = () => {
    if (!frozen || typeof document.getAnimations !== "function") return;
    for (const a of document.getAnimations()) {
      // paused ones are already driven by someone (the Magic UI host scrubs its CSS keyframes itself)
      if (held.has(a) || a.playState !== "running" || !(a.playbackRate > 0)) continue;
      a.pause();
      a.currentTime = 0;
      held.set(a, { from: now, set: 0 });
    }
  };

  const moveAnimations = () => {
    for (const [a, h] of held) {
      if (a.playState === "idle" || a.playState === "finished") {
        held.delete(a);
        continue;
      }
      // someone else moved it: it's theirs again
      if (Math.abs(Number(a.currentTime) - h.set) > 0.5) {
        held.delete(a);
        continue;
      }
      if (a.playState === "running") a.pause();
      const target = (now - h.from) * a.playbackRate;
      const end = a.effect?.getComputedTiming().endTime;
      if (typeof end === "number" && Number.isFinite(end) && target >= end) {
        held.delete(a);
        try {
          // finish(), not just the end time: libraries wait for `finished` to keep the final look
          a.finish();
        } catch {
          a.currentTime = end;
        }
        continue;
      }
      a.currentTime = target;
      h.set = target;
    }
  };

  const advance = (ms: number) => {
    if (!frozen) freeze();
    sweep();
    const until = now + Math.max(0, Number(ms) || 0);
    // timers due by then, in order, each seeing the time it was due
    for (let n = 0; n < MAX_TIMERS_PER_FRAME; n++) {
      let next: Timer | undefined;
      for (const t of timers.values()) if (t.at <= until && (!next || t.at < next.at || (t.at === next.at && t.id < next.id))) next = t;
      if (!next) break;
      now = Math.max(now, next.at);
      if (next.every) next.at += next.every;
      else timers.delete(next.id);
      run(next);
    }
    now = until;
    moveAnimations();
    // one animation frame per picture; frames asked for from inside it wait for the next picture
    const due = [...frames.values()];
    frames.clear();
    for (const cb of due) {
      try {
        cb(now);
      } catch (e) {
        report(e);
      }
    }
  };

  return { advance, sweep, real: { setTimeout: real.setTimeout, clearTimeout: real.clearTimeout, requestAnimationFrame: real.requestAnimationFrame } };
}

window.__PM_CLOCK__ ??= install();
