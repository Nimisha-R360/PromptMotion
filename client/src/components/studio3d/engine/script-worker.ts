import { Sandbox } from "./sandbox";
import type { ScriptSource, Tick } from "./script-api";

/** 3D Studio · runs the game's scripts off the page's thread, so an endless loop never freezes it. */

type In = { type: "start"; objects: { id: string; name: string; p: number[] }[]; scripts: ScriptSource[] } | { type: "tick"; tick: Tick };

let sandbox: Sandbox | null = null;
self.onmessage = async ({ data }: MessageEvent<In>) => {
  try {
    if (data.type === "start") {
      const made = await Sandbox.create(data.objects, data.scripts);
      sandbox = made.sandbox;
      self.postMessage(made.first);
    } else self.postMessage(sandbox?.tick(data.tick) ?? []);
  } catch (e) {
    self.postMessage([["error", "", (e as Error).message]]);
  }
};
