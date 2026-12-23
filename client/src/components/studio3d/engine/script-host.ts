import type { Command, ScriptSource, Tick } from "./script-api";

/** How long the worker may stay silent before the scripts are given up on. */
const SILENT_MS = 4000;

/** 3D Studio · the game's side of its scripts: one question and one answer at a time. */
export interface ScriptHost {
  ask(tick: Tick): Promise<Command[]>;
  dispose(): void;
}

export async function startScripts(objects: { id: string; name: string; p: number[] }[], scripts: ScriptSource[]): Promise<{ host: ScriptHost; first: Command[] }> {
  const worker = new Worker(new URL("./script-worker.ts", import.meta.url), { type: "module" });
  let dead = false;
  const send = (message: unknown, ms: number) =>
    new Promise<Command[]>((resolve) => {
      if (dead) return resolve([]);
      const done = (c: Command[]) => {
        clearTimeout(timer);
        worker.onmessage = worker.onerror = null;
        resolve(c);
      };
      const timer = setTimeout(() => {
        dead = true;
        worker.terminate();
        done([["error", "", "The scripts stopped answering and were switched off."]]);
      }, ms);
      worker.onmessage = (e: MessageEvent<Command[]>) => done(e.data);
      worker.onerror = (e) => done([["error", "", `The scripts couldn't run: ${e.message || "the worker didn't load"}`]]);
      worker.postMessage(message);
    });
  const first = await send({ type: "start", objects, scripts }, 20_000);
  return {
    host: {
      ask: (tick) => send({ type: "tick", tick }, SILENT_MS),
      dispose: () => {
        dead = true;
        worker.terminate();
      },
    },
    first,
  };
}
