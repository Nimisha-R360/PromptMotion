/**
 * 3D Studio · what users' scripts can use. PRELUDE runs inside QuickJS (a JavaScript engine in WebAssembly, in a Web
 * Worker): a script sees only what is defined here, never the page, cookies, the network or the app's API. Each frame
 * the game sends what has changed (`__tick`) and gets back a list of things to do.
 */

export const PRELUDE = `
"use strict";
(() => {
  const out = [];
  const objects = new Map();
  const byName = new Map();
  const scripts = new Map();
  const timers = [];
  let clock = 0;
  let score = 0;
  let spawned = 0;
  globalThis.__current = "";
  const n = (v, d = 0) => (Number.isFinite(+v) ? +v : d);
  const text = (v) => String(v).slice(0, 300);
  const point = (x, y, z) => (x && typeof x === "object" ? [n(x.x), n(x.y), n(x.z)] : [n(x), n(y), n(z)]);
  const view = (id) => objects.get(id) || { p: [0, 0, 0], v: [0, 0, 0] };
  const api = (id, name) => {
    const cmd = (c, ...a) => { out.push([c, id, ...a]); return me; };
    const me = {
      id, name,
      get position() { const p = view(id).p; return { x: p[0], y: p[1], z: p[2] }; },
      get velocity() { const v = view(id).v || [0, 0, 0]; return { x: v[0], y: v[1], z: v[2] }; },
      get exists() { return objects.has(id); },
      distanceTo(o) { const a = me.position, b = o.position || o; return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z); },
      setPosition(x, y, z) { const p = point(x, y, z); view(id).p = p; return cmd("place", ...p); },
      move(x, y, z) { const d = point(x, y, z), p = view(id).p; return me.setPosition(p[0] + d[0], p[1] + d[1], p[2] + d[2]); },
      moveTo(target, speed) { const t = target.position || target; return cmd("walk", ...point(t), n(speed, 2)); },
      turn(deg) { return cmd("turn", n(deg)); },
      setRotation(x, y, z) { return cmd("rotate", ...point(x, y, z)); },
      setScale(s) { return cmd("scale", n(s, 1)); },
      setColor(c) { return cmd("color", text(c)); },
      show() { return cmd("show", true); },
      hide() { return cmd("show", false); },
      setVelocity(x, y, z) { return cmd("velocity", ...point(x, y, z)); },
      push(x, y, z) { return cmd("push", ...point(x, y, z)); },
      playAnimation() { return cmd("animate", true); },
      stopAnimation() { return cmd("animate", false); },
      playSound() { return cmd("sound", true); },
      stopSound() { return cmd("sound", false); },
      clone(x, y, z) {
        if (spawned >= 500) throw new Error("at most 500 copies");
        const copy = "copy:" + ++spawned;
        const p = x === undefined ? view(id).p : point(x, y, z);
        objects.set(copy, { p, v: [0, 0, 0] });
        out.push(["clone", id, copy, ...p]);
        return api(copy, name);
      },
      remove() { objects.delete(id); return cmd("remove"); },
    };
    return me;
  };
  const find = (name) => { const id = byName.get(String(name).toLowerCase()); return id && objects.has(id) ? api(id, name) : null; };
  const findAll = (name) => { const k = String(name).toLowerCase(); return [...objects].filter(([, o]) => o.name === k).map(([id]) => api(id, name)); };
  const keys = new Set();
  const player = {
    get position() { const p = view("player").p; return { x: p[0], y: p[1], z: p[2] }; },
    teleport(x, y, z) { const p = point(x, y, z); view("player").p = p; out.push(["teleport", "player", ...p]); },
    push(x, y, z) { out.push(["push", "player", ...point(x, y, z)]); },
    setSpeed(v) { out.push(["speed", "player", n(v, 4)]); },
    hurt() { out.push(["hurt", "player"]); },
  };
  const game = {
    get score() { return score; },
    get time() { return clock; },
    addScore(v) { score += n(v, 1); out.push(["score", "", n(v, 1)]); },
    say(t, seconds) { out.push(["say", "", text(t), n(seconds, 3)]); },
    win(t) { out.push(["win", "", t === undefined ? "You won!" : text(t)]); },
    lose(t) { out.push(["lose", "", t === undefined ? "Game over" : text(t)]); },
  };
  const listeners = { message: [] };
  const run = (id, fn, ...a) => {
    const s = scripts.get(id);
    if (!s || s.off) return;
    globalThis.__current = id;
    try { fn(...a); } catch (e) {
      // the same mistake 60 times a second is one message; a script that keeps failing is stopped
      if (++s.errors <= 1) out.push(["error", id, String(e && e.message || e).slice(0, 300)]);
      if (s.errors >= 120) s.off = true;
    }
  };
  globalThis.__world = (json) => {
    for (const o of JSON.parse(json)) {
      objects.set(o.id, { p: o.p, v: [0, 0, 0], name: o.name.toLowerCase() });
      if (!byName.has(o.name.toLowerCase())) byName.set(o.name.toLowerCase(), o.id);
    }
  };
  globalThis.__add = (id, name, make) => {
    const s = { errors: 0, off: false, start: [], update: [], touch: [], interact: [], key: [] };
    scripts.set(id, s);
    const on = (list) => (fn) => { if (typeof fn === "function") list.push(fn); };
    const later = (seconds, fn, every) => { const t = { id, at: clock + Math.max(0, n(seconds)), fn, every: every ? Math.max(0.02, n(seconds)) : 0 }; if (timers.length < 1000) timers.push(t); return () => { t.fn = null; }; };
    run(id, () => make(
      api(id, name), find, findAll, player, game, on(s.start), on(s.update), on(s.touch), on(s.interact),
      (key, fn) => { if (typeof fn === "function") s.key.push([String(key), fn]); },
      (key) => keys.has(String(key)),
      (s2, fn) => later(s2, fn, false), (s2, fn) => later(s2, fn, true),
      (a, b) => a + Math.random() * (b - a),
      (name2, data) => { out.push(["message", id, text(name2)]); for (const l of [...listeners.message]) if (l.name === String(name2)) run(l.id, l.fn, data); },
      (name2, fn) => { if (typeof fn === "function") listeners.message.push({ id, name: String(name2), fn }); },
      (...a) => { out.push(["log", id, a.map((v) => { try { return typeof v === "string" ? v : JSON.stringify(v); } catch { return String(v); } }).join(" ").slice(0, 500)]); }
    ));
  };
  globalThis.__off = (id) => { const s = scripts.get(id); if (s) s.off = true; };
  let started = false;
  globalThis.__tick = (json) => {
    const t = JSON.parse(json);
    clock = t.time;
    score = t.score;
    for (const [id, p, v] of t.moved) { const o = objects.get(id); if (o) { o.p = p; o.v = v; } else objects.set(id, { p, v, name: "" }); }
    for (const id of t.gone) objects.delete(id);
    if (!started) { started = true; for (const [id, s] of scripts) for (const f of s.start) run(id, f); }
    for (const e of t.events) {
      if (e[0] === "down") { keys.add(e[1]); for (const [id, s] of scripts) for (const [k, f] of s.key) if (k === e[1]) run(id, f); }
      else if (e[0] === "up") keys.delete(e[1]);
      else if (e[0] === "interact") { const s = scripts.get(e[1]); if (s) for (const f of s.interact) run(e[1], f); }
      else if (e[0] === "touch") { const s = scripts.get(e[1]); if (s) for (const f of s.touch) run(e[1], f, e[2] === "player" ? player : api(e[2], e[3])); }
    }
    for (let i = timers.length - 1; i >= 0; i--) {
      const m = timers[i];
      if (!m.fn) { timers.splice(i, 1); continue; }
      if (m.at > clock) continue;
      const f = m.fn;
      if (m.every) m.at = Math.max(clock, m.at + m.every); else timers.splice(i, 1);
      run(m.id, f);
    }
    for (const [id, s] of scripts) if (objects.has(id)) for (const f of s.update) run(id, f, t.dt);
    globalThis.__current = "";
    return JSON.stringify(out.splice(0, 5000));
  };
})();
`;

/** the names a script gets, in the order __add passes them */
export const PARAMS = ["self", "find", "findAll", "player", "game", "onStart", "onUpdate", "onTouch", "onInteract", "onKey", "keyDown", "after", "every", "random", "send", "onMessage", "log"];

/** For the editor's suggestions. */
export const TYPES = `
interface Point { x: number; y: number; z: number }
interface Thing {
  readonly id: string; readonly name: string;
  /** where it is in the world, in metres (y is up) */
  readonly position: Point;
  readonly velocity: Point;
  readonly exists: boolean;
  distanceTo(other: Thing | Player | Point): number;
  setPosition(x: number, y: number, z: number): Thing;
  setPosition(p: Point): Thing;
  /** move by so many metres */
  move(x: number, y: number, z: number): Thing;
  /** walk there around walls, at so many metres a second */
  moveTo(target: Thing | Player | Point, speed?: number): Thing;
  /** turn around its upright axis, in degrees */
  turn(degrees: number): Thing;
  setRotation(x: number, y: number, z: number): Thing;
  setScale(scale: number): Thing;
  setColor(hex: string): Thing;
  show(): Thing; hide(): Thing;
  /** only for objects with a dynamic body */
  setVelocity(x: number, y: number, z: number): Thing;
  push(x: number, y: number, z: number): Thing;
  playAnimation(): Thing; stopAnimation(): Thing;
  playSound(): Thing; stopSound(): Thing;
  /** a copy of it, here or at a place */
  clone(x?: number, y?: number, z?: number): Thing;
  remove(): Thing;
}
interface Player { readonly position: Point; teleport(x: number, y: number, z: number): void; push(x: number, y: number, z: number): void; setSpeed(metresPerSecond: number): void; /** take a life */ hurt(): void }
/** the object this script is on */
declare const self: Thing;
declare const player: Player;
declare const game: { readonly score: number; readonly time: number; addScore(points: number): void; say(text: string, seconds?: number): void; win(text?: string): void; lose(text?: string): void };
/** the first object with this name */
declare function find(name: string): Thing | null;
declare function findAll(name: string): Thing[];
declare function onStart(fn: () => void): void;
/** every frame; dt is the time since the last one, in seconds */
declare function onUpdate(fn: (dt: number) => void): void;
/** the player or another object touches this one */
declare function onTouch(fn: (other: Thing | Player) => void): void;
/** the player presses E near this object */
declare function onInteract(fn: () => void): void;
/** a key is pressed, by its place on the keyboard: "KeyF", "Digit1", "Enter" … */
declare function onKey(key: string, fn: () => void): void;
declare function keyDown(key: string): boolean;
/** call fn once after so many seconds; returns a function that cancels it */
declare function after(seconds: number, fn: () => void): () => void;
declare function every(seconds: number, fn: () => void): () => void;
declare function random(min: number, max: number): number;
/** tell other scripts something */
declare function send(name: string, data?: any): void;
declare function onMessage(name: string, fn: (data: any) => void): void;
declare function log(...values: any[]): void;
`;

export type Command = [string, string, ...(string | number | boolean)[]];
export interface Tick {
  dt: number;
  time: number;
  score: number;
  moved: [string, [number, number, number], [number, number, number]][];
  gone: string[];
  events: (string | number)[][];
}
export interface ScriptSource {
  id: string;
  name: string;
  code: string;
}
