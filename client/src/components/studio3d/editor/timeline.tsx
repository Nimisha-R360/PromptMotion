import { useEffect, useRef, useState } from "react";
import { KeyRound, Pause, Play, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { AnimationComponent, AnimationKey, Vec3 } from "@backend/lib/studio3d/scene-types";
import { animTime } from "../engine/sim";
import { Num, VecRow } from "./fields";
import { round, useEditor, useEditorStore } from "./state";
import { withKey } from "./viewport";

/**
 * 3D Studio · an object's animation: moments ("keys") on a line of time. While the timeline is open, moving, turning or
 * sizing the object in the view sets the key at the marked moment.
 */
export function Timeline({ id }: { id: string }) {
  const store = useEditorStore();
  const o = useEditor((e) => e.scene.objects.find((x) => x.id === id));
  const t = useEditor((e) => (e.preview?.id === id ? e.preview.t : null));
  const [playing, setPlaying] = useState(false);
  const line = useRef<HTMLDivElement>(null);
  const dragging = useRef<number | null>(null);
  const a = o?.components.animation;

  useEffect(() => {
    store.setState({ preview: { id, t: 0 } });
    return () => store.setState({ preview: null });
  }, [id, store]);

  const timing = a && `${a.duration}:${a.repeat}`;
  useEffect(() => {
    if (!playing) return;
    const from = performance.now();
    let frame = 0;
    const step = () => {
      const now = store.getState().scene.objects.find((x) => x.id === id)?.components.animation;
      const s = (performance.now() - from) / 1000;
      if (!now || (now.repeat === "once" && s > now.duration)) return setPlaying(false);
      store.setState({ preview: { id, t: animTime(now, s) } });
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [playing, id, store, timing]);

  if (!o || !a) return null;
  const at = Math.min(t ?? 0, a.duration);
  const set = (next: Partial<AnimationComponent>, key: string) => store.getState().setComponent(id, "animation", { ...a, ...next }, `${id}:anim:${key}`);
  const seek = (v: number) => {
    setPlaying(false);
    store.setState({ preview: { id, t: round(Math.min(a.duration, Math.max(0, v))) } });
  };
  const timeAt = (x: number) => {
    const r = line.current!.getBoundingClientRect();
    return round(Math.min(1, Math.max(0, (x - r.left) / r.width)) * a.duration);
  };
  const here = a.keys.findIndex((k) => Math.abs(k.t - at) < 0.02);
  const key: AnimationKey | undefined = a.keys[here];
  const put = (v: Partial<AnimationKey>) => set({ keys: withKey(a.keys, at, v) }, `key:${at}`);

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="icon-sm" variant="outline" aria-label={playing ? "Stop" : "Play the animation"} onClick={() => setPlaying((p) => !p)}>
          {playing ? <Pause /> : <Play />}
        </Button>
        <div className="w-20">
          <Num label="Moment" value={at} unit="s" min={0} max={a.duration} onChange={seek} />
        </div>
        <span className="text-xs text-muted-foreground">of {a.duration} s</span>
        <Button size="sm" variant="outline" onClick={() => put({ position: key?.position ?? o.position, rotation: key?.rotation ?? o.rotation, scale: key?.scale ?? o.scale })} disabled={here >= 0}>
          <KeyRound /> Add a key here
        </Button>
        {here >= 0 && (
          <Button size="sm" variant="ghost" onClick={() => set({ keys: a.keys.filter((_, i) => i !== here) }, "remove")}>
            <Trash2 /> Remove this key
          </Button>
        )}
        <span className="text-xs text-muted-foreground">Move the mark, then move the object in the view.</span>
      </div>
      <div
        ref={line}
        role="slider"
        aria-label="Moment in the animation"
        aria-valuemin={0}
        aria-valuemax={a.duration}
        aria-valuenow={at}
        tabIndex={0}
        className="relative h-9 shrink-0 cursor-pointer touch-none rounded-md border bg-muted/40 outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            seek(at + (e.key === "ArrowRight" ? 0.1 : -0.1));
          }
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          const time = timeAt(e.clientX);
          const near = a.keys.findIndex((k) => (Math.abs(k.t - time) / a.duration) * e.currentTarget.clientWidth < 8);
          dragging.current = near >= 0 ? near : -1;
          seek(near >= 0 ? a.keys[near].t : time);
        }}
        onPointerMove={(e) => {
          const i = dragging.current;
          if (i === null) return;
          const time = timeAt(e.clientX);
          if (i >= 0 && a.keys[i]) {
            // keys keep their order
            const low = i ? a.keys[i - 1].t + 0.05 : 0;
            const high = i < a.keys.length - 1 ? a.keys[i + 1].t - 0.05 : a.duration;
            const moved = round(Math.min(high, Math.max(low, time)));
            if (moved !== a.keys[i].t) set({ keys: a.keys.map((k, j) => (j === i ? { ...k, t: moved } : k)) }, `drag:${i}`);
            seek(moved);
          } else seek(time);
        }}
        onPointerUp={() => (dragging.current = null)}
        onPointerCancel={() => (dragging.current = null)}
      >
        {a.keys.map((k, i) => (
          <span key={i} className={cn("absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[2px] border border-background", i === here ? "bg-primary" : "bg-muted-foreground")} style={{ left: `${Math.min(100, (k.t / a.duration) * 100)}%` }} />
        ))}
        <span className="pointer-events-none absolute inset-y-0 w-px bg-primary" style={{ left: `${(at / a.duration) * 100}%` }} />
      </div>
      {key && (
        <div className="grid max-w-3xl gap-3 sm:grid-cols-3">
          <VecRow label="Position (m)" value={key.position ?? o.position} onChange={(position: Vec3) => put({ position })} />
          <VecRow label="Rotation (°)" step={5} value={key.rotation ?? o.rotation} onChange={(rotation: Vec3) => put({ rotation })} />
          <VecRow label="Scale" min={0.001} value={key.scale ?? o.scale} onChange={(scale: Vec3) => put({ scale })} />
        </div>
      )}
    </div>
  );
}
