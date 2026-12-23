import { newQuickJSWASMModuleFromVariant, type QuickJSContext, type QuickJSRuntime } from "quickjs-emscripten-core";
import variant from "@jitl/quickjs-singlefile-browser-release-sync";
import { PARAMS, PRELUDE, type Command, type ScriptSource, type Tick } from "./script-api";

/** 3D Studio · the engine users' scripts run in, with limits on memory and time. Used by the worker (script-worker.ts). */

const MEMORY = 64 * 1024 * 1024;
/** one frame of all scripts together, and starting them */
const FRAME_MS = 80;
const START_MS = 1000;

export class Sandbox {
  private deadline = 0;
  private constructor(
    private readonly runtime: QuickJSRuntime,
    private readonly vm: QuickJSContext,
  ) {}

  static async create(objects: { id: string; name: string; p: number[] }[], scripts: ScriptSource[]): Promise<{ sandbox: Sandbox; first: Command[] }> {
    const quickjs = await newQuickJSWASMModuleFromVariant(variant);
    const runtime = quickjs.newRuntime();
    runtime.setMemoryLimit(MEMORY);
    runtime.setMaxStackSize(512 * 1024);
    const s = new Sandbox(runtime, runtime.newContext());
    runtime.setInterruptHandler(() => performance.now() > s.deadline);
    s.run(PRELUDE, START_MS);
    s.call("__world", JSON.stringify(objects), START_MS);
    const first: Command[] = [];
    for (const { id, name, code } of scripts) {
      const why = s.run(`__add(${JSON.stringify(id)}, ${JSON.stringify(name)}, function (${PARAMS.join(", ")}) {\n${code}\n});`, START_MS, "script.js");
      if (why) first.push(["error", id, why === "stuck" ? "It takes too long (an endless loop?). It was stopped." : why]);
      if (why === "stuck") s.run(`__off(${JSON.stringify(id)})`, START_MS);
    }
    return { sandbox: s, first };
  }

  /** null: fine; else what went wrong ("stuck": the time ran out) */
  private run(code: string, ms: number, file = "prelude.js"): string | null {
    this.deadline = performance.now() + ms;
    const r = this.vm.evalCode(code, file);
    if (!r.error) {
      r.value.dispose();
      return null;
    }
    return this.reason(r.error);
  }

  private reason(handle: { dispose(): void }): string {
    const e = this.vm.dump(handle as never) as { message?: string; name?: string; stack?: string } | string;
    handle.dispose();
    if (typeof e === "string") return e;
    if (/interrupted/i.test(e?.message ?? "")) return "stuck";
    // the wrapper adds a line above the user's first one
    const line = /script\.js:(\d+)/.exec(e?.stack ?? "")?.[1];
    return `${e?.name ?? "Error"}: ${e?.message ?? "unknown"}${line ? ` (line ${Math.max(1, Number(line) - 1)})` : ""}`;
  }

  private call(name: string, arg: string, ms: number): { value: string } | { error: string } {
    const { vm } = this;
    this.deadline = performance.now() + ms;
    const fn = vm.getProp(vm.global, name);
    const a = vm.newString(arg);
    const r = vm.callFunction(fn, vm.undefined, a);
    fn.dispose();
    a.dispose();
    if (r.error) return { error: this.reason(r.error) };
    const value = vm.typeof(r.value) === "string" ? vm.getString(r.value) : "";
    r.value.dispose();
    return { value };
  }

  tick(t: Tick): Command[] {
    const r = this.call("__tick", JSON.stringify(t), FRAME_MS);
    if ("value" in r) return JSON.parse(r.value || "[]") as Command[];
    // one script used up the time: it is stopped, the others go on with the next frame
    this.deadline = performance.now() + START_MS;
    const h = this.vm.getProp(this.vm.global, "__current");
    const id = this.vm.typeof(h) === "string" ? this.vm.getString(h) : "";
    h.dispose();
    if (id) this.run(`__off(${JSON.stringify(id)})`, START_MS);
    return [["error", id, r.error === "stuck" ? "It takes too long (an endless loop?). It was stopped." : r.error]];
  }

  dispose() {
    this.vm.dispose();
    this.runtime.dispose();
  }
}
