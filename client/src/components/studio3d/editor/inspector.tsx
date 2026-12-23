import { Clapperboard, Code, Combine, Copy, Focus, Group, Plus, Sparkles, Trash2, Ungroup } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { isSolid } from "@backend/lib/studio3d/scene-math";
import {
  BEHAVIOURS,
  BEHAVIOUR_TYPES,
  CSG_OPS,
  DEFAULT_BODY,
  DEFAULT_LIGHT,
  DEFAULT_MATERIAL,
  JOINTS,
  LIGHTS,
  LIMITS,
  MATERIALS,
  PARTICLES,
  PLAYERS,
  QUALITIES,
  SKIES,
  descendants,
  newBehaviour,
  paramsOf,
  type Behaviour,
  type Components,
  type MaterialComponent,
  type SceneObject,
  type Vec3,
} from "@backend/lib/studio3d/scene-types";
import { presetValues } from "../engine/materials";
import { Check, Choice, Color, Num, NumRow, Row, Section, Slide, TextRow, VecRow } from "./fields";
import { useOpenMake } from "./make-context";
import { useEditor, useEditorStore, usePicked } from "./state";

/** 3D Studio · the properties of what is picked, or of the whole scene when nothing is. */

export const STARTER_SCRIPT = `// Runs in Play. "self" is this object.
onStart(() => {
  game.say("Hello from " + self.name);
});

onUpdate((dt) => {
  self.turn(45 * dt);
});
`;

export function Inspector() {
  const o = usePicked();
  const picked = useEditor((e) => e.picked);
  const locked = useEditor((e) => e.locked);
  return (
    <fieldset disabled={locked} className="h-full min-h-0 min-w-0 overflow-y-auto [scrollbar-width:thin]">
      {o ? <ObjectPanel key={o.id} o={o} /> : picked.length > 1 ? <ManyPanel ids={picked} /> : <ScenePanel />}
    </fieldset>
  );
}

function Actions({ children }: { children?: React.ReactNode }) {
  const store = useEditorStore();
  return (
    <div className="flex flex-wrap gap-1 border-b p-2">
      <Button size="xs" variant="outline" onClick={() => store.getState().view?.frame(store.getState().picked)}>
        <Focus /> Focus
      </Button>
      <Button size="xs" variant="outline" onClick={() => store.getState().duplicate()}>
        <Copy /> Duplicate
      </Button>
      {children}
      <Button size="xs" variant="outline" onClick={() => store.getState().remove()}>
        <Trash2 /> Delete
      </Button>
    </div>
  );
}

const CSG_LABEL = { join: "Join", cut: "Cut (first minus the rest)", intersect: "Keep the overlap" } as const;

function ManyPanel({ ids }: { ids: string[] }) {
  const store = useEditorStore();
  const objects = useEditor((e) => e.scene.objects);
  const chosen = ids.flatMap((id) => objects.find((o) => o.id === id) ?? []);
  const solid = chosen.every(isSolid);
  const surfaces = chosen.filter((o) => o.components.mesh && o.components.mesh.shape !== "model");
  const first = surfaces[0]?.components.material ?? DEFAULT_MATERIAL;
  const paint = (set: Partial<MaterialComponent>, key: string) =>
    store.getState().update(
      surfaces.map((o) => o.id),
      (o) => ({ ...o, components: { ...o.components, material: { ...(o.components.material ?? DEFAULT_MATERIAL), ...set } } }),
      key,
    );
  return (
    <>
      <p className="px-3 pt-3 pb-1 text-sm font-medium">{ids.length} objects</p>
      <Actions>
        <Button size="xs" variant="outline" onClick={() => store.getState().group()}>
          <Group /> Group
        </Button>
      </Actions>
      {solid && (
        <Section title="Combine shapes">
          {CSG_OPS.map((op) => (
            <Button
              key={op}
              size="sm"
              variant="outline"
              className="justify-start"
              onClick={() => {
                const why = store.getState().combine(op);
                if (why) toast.error(`Can't combine them: ${why}.`);
              }}
            >
              <Combine /> {CSG_LABEL[op]}
            </Button>
          ))}
          <p className="text-xs text-muted-foreground">
            The first one picked is <b className="font-medium text-foreground">{chosen[0]?.name}</b>.
          </p>
        </Section>
      )}
      {surfaces.length > 0 && (
        <Section title="Material">
          <Choice label="Look" value={first.preset} options={MATERIALS} onChange={(v) => paint({ preset: v as MaterialComponent["preset"], roughness: undefined, metalness: undefined, opacity: undefined }, "look")} />
          <Color label="Colour" value={first.color} onChange={(color) => paint({ color }, "many-color")} />
        </Section>
      )}
    </>
  );
}

type Set_ = <K extends keyof Components>(name: K, value: Components[K] | undefined) => void;

function ObjectPanel({ o }: { o: SceneObject }) {
  const store = useEditorStore();
  const objects = useEditor((e) => e.scene.objects);
  const c = o.components;
  const update = (set: Partial<SceneObject>, key: string) => store.getState().update([o.id], (x) => ({ ...x, ...set }), `${o.id}:${key}`);
  const set: Set_ = (name, value) => store.getState().setComponent(o.id, name, value, `${o.id}:${name}`);
  const inside = descendants(objects, o.id);
  const parents = objects.filter((x) => x.id !== o.id && !inside.has(x.id));
  const isGroup = !Object.keys(c).length && inside.size > 0;
  return (
    <>
      <div className="flex flex-col gap-1 p-3 pb-1">
        <input aria-label="Name" value={o.name} maxLength={LIMITS.name} onChange={(e) => update({ name: e.target.value }, "name")} onBlur={(e) => !e.target.value.trim() && update({ name: "Object" }, "name")} className="w-full rounded-md bg-transparent px-1 py-0.5 text-sm font-medium outline-none hover:bg-muted focus:bg-muted" />
        <div className="flex gap-4 px-1">
          <Check label="Visible" checked={o.visible} onChange={(visible) => update({ visible }, "visible")} />
          <Check label="Locked" checked={o.locked} onChange={(locked) => update({ locked }, "locked")} />
        </div>
      </div>
      <Actions>
        {isGroup && (
          <Button size="xs" variant="outline" onClick={() => store.getState().ungroup()}>
            <Ungroup /> Ungroup
          </Button>
        )}
      </Actions>
      <Section title="Place">
        <VecRow label="Position (m)" value={o.position} min={-LIMITS.coord} max={LIMITS.coord} onChange={(position) => update({ position }, "position")} />
        <VecRow label="Rotation (°)" value={o.rotation} step={5} onChange={(rotation) => update({ rotation }, "rotation")} />
        <VecRow label="Scale" value={o.scale} min={0.001} max={LIMITS.scale} onChange={(scale) => update({ scale }, "scale")} />
        <Choice
          label="Inside"
          value={o.parent ?? ""}
          options={[{ value: "", label: "The scene" }, ...parents.map((p) => ({ value: p.id, label: p.name }))]}
          onChange={(v) => {
            const why = store.getState().move(o.id, v || null);
            if (why) toast.error(why);
          }}
        />
      </Section>
      {c.mesh && (
        <Section title={c.mesh.shape === "model" ? "Model" : "Shape"}>
          <VecRow label="Size (m)" marks={["Width", "Height", "Depth"]} value={c.mesh.size} min={0.01} max={LIMITS.size} onChange={(size) => set("mesh", { ...c.mesh!, size })} />
          {c.mesh.csg && <Choice label="Pieces" value={c.mesh.csg.op} options={CSG_OPS.map((v) => ({ value: v, label: CSG_LABEL[v] }))} onChange={(op) => set("mesh", { ...c.mesh!, csg: { ...c.mesh!.csg!, op: op as "join" } })} />}
          <Choice label="Player" value={c.collider ? "solid" : c.trigger ? "trigger" : "through"} options={[{ value: "solid", label: "Is stopped by it" }, { value: "through", label: "Goes through it" }, { value: "trigger", label: "Goes through, is noticed" }]} onChange={(v) => store.getState().update([o.id], (x) => ({ ...x, components: withContact(x.components, v) }))} />
        </Section>
      )}
      {c.mesh && c.mesh.shape !== "model" && <MaterialPanel o={o} m={c.material ?? DEFAULT_MATERIAL} set={set} />}
      {c.light && <LightPanel c={c} set={set} />}
      {c.behaviours?.map((b, i) => (
        <BehaviourPanel key={i} b={b} onChange={(next) => set("behaviours", next ? c.behaviours!.map((x, j) => (j === i ? next : x)) : c.behaviours!.length > 1 ? c.behaviours!.filter((_, j) => j !== i) : undefined)} />
      ))}
      {c.body && (
        <Section title="Physics" onRemove={() => store.getState().update([o.id], (x) => ({ ...x, components: { ...x.components, body: undefined, joint: undefined } }))}>
          <Choice label="Moves" value={c.body.type} options={[{ value: "dynamic", label: "Falls and is pushed" }, { value: "kinematic", label: "Only by itself" }]} onChange={(v) => set("body", { ...c.body!, type: v as "dynamic" })} />
          {c.body.type === "dynamic" && (
            <>
              <NumRow label="Mass" unit="kg" value={c.body.mass} min={0.01} max={100000} onChange={(mass) => set("body", { ...c.body!, mass })} />
              <Check label="Stays upright" checked={c.body.upright} onChange={(upright) => set("body", { ...c.body!, upright })} />
            </>
          )}
          <Slide label="Friction" max={2} value={c.body.friction} onChange={(friction) => set("body", { ...c.body!, friction })} />
          <Slide label="Bounce" value={c.body.bounce} onChange={(bounce) => set("body", { ...c.body!, bounce })} />
        </Section>
      )}
      {c.joint && (
        <Section title="Joint" onRemove={() => set("joint", undefined)}>
          <Choice label="Kind" value={c.joint.type} options={JOINTS} onChange={(v) => set("joint", { ...c.joint!, type: v as "ball" })} />
          <Choice label="Held by" value={c.joint.to ?? ""} options={[{ value: "", label: "The world" }, ...objects.filter((x) => x.id !== o.id && x.components.mesh).map((x) => ({ value: x.id, label: x.name }))]} onChange={(v) => set("joint", { ...c.joint!, to: v || null })} />
          {c.joint.type === "hinge" && <Choice label="Turns around" value={c.joint.axis} options={["x", "y", "z"]} onChange={(v) => set("joint", { ...c.joint!, axis: v as "x" })} />}
          <VecRow label="Held at (m from its base)" value={c.joint.anchor} onChange={(anchor) => set("joint", { ...c.joint!, anchor })} />
        </Section>
      )}
      {c.script && (
        <Section title="Script" onRemove={() => set("script", undefined)}>
          <Check label="On" checked={c.script.enabled} onChange={(enabled) => set("script", { ...c.script!, enabled })} />
          <Button size="sm" variant="outline" onClick={() => store.setState({ dock: { kind: "script", id: o.id } })}>
            <Code /> Edit the script
          </Button>
        </Section>
      )}
      {c.animation && (
        <Section title="Animation" onRemove={() => set("animation", undefined)}>
          <NumRow label="Length" unit="s" value={c.animation.duration} min={0.1} max={600} onChange={(duration) => set("animation", { ...c.animation!, duration })} />
          <Choice label="Repeat" value={c.animation.repeat} options={[{ value: "loop", label: "Again and again" }, { value: "pingpong", label: "Back and forth" }, { value: "once", label: "Once" }]} onChange={(v) => set("animation", { ...c.animation!, repeat: v as "loop" })} />
          <Check label="Starts with the game" checked={c.animation.autoplay} onChange={(autoplay) => set("animation", { ...c.animation!, autoplay })} />
          <Button size="sm" variant="outline" onClick={() => store.setState({ dock: { kind: "animation", id: o.id } })}>
            <Clapperboard /> Open the timeline
          </Button>
        </Section>
      )}
      {c.particles && (
        <Section title="Particles" onRemove={() => set("particles", undefined)}>
          <Choice label="Kind" value={c.particles.preset} options={PARTICLES} onChange={(v) => set("particles", { ...c.particles!, preset: v as "fire" })} />
          <Color label="Colour" value={c.particles.color} onChange={(color) => set("particles", { ...c.particles!, color })} />
          <Slide label="How many" min={0.1} max={5} step={0.1} value={c.particles.amount} onChange={(amount) => set("particles", { ...c.particles!, amount })} />
          <Slide label="How large" min={0.1} max={10} step={0.1} value={c.particles.size} onChange={(size) => set("particles", { ...c.particles!, size })} />
        </Section>
      )}
      {c.audio && <AudioPanel c={c} set={set} />}
      {c.camera && (
        <Section title="Camera" onRemove={() => set("camera", undefined)}>
          <NumRow label="Angle" unit="°" step={1} min={10} max={120} value={c.camera.fov} onChange={(fov) => set("camera", { ...c.camera!, fov })} />
          <NumRow label="Order" step={1} min={0} max={1000} value={c.camera.order} onChange={(order) => set("camera", { ...c.camera!, order: Math.round(order) })} />
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              const v = store.getState().view?.camera();
              if (!v) return;
              if (o.parent) return void toast.error("Take the camera out of its group first.");
              update({ position: v.position, rotation: v.rotation }, "from-view");
            }}
          >
            Look from here
          </Button>
          <p className="text-xs text-muted-foreground">The walkthrough video goes from camera to camera in this order.</p>
        </Section>
      )}
      <AddComponent o={o} set={set} />
    </>
  );
}

function withContact(c: Components, v: string): Components {
  const next = { ...c };
  delete next.collider;
  delete next.trigger;
  if (v === "solid") next.collider = {};
  if (v === "trigger") next.trigger = {};
  return next;
}

function MaterialPanel({ o, m, set }: { o: SceneObject; m: MaterialComponent; set: Set_ }) {
  const media = useEditor((e) => e.media);
  const openMake = useOpenMake();
  const v = presetValues(m);
  const surfaces = media.filter((x) => x.status === "done" && (x.kind === "image" || x.kind === "video"));
  const put = (more: Partial<MaterialComponent>) => set("material", { ...m, ...more });
  return (
    <Section title="Material">
      <Choice label="Look" value={m.preset} options={MATERIALS} onChange={(p) => put({ preset: p as MaterialComponent["preset"], roughness: undefined, metalness: undefined, opacity: undefined })} />
      <Color label="Colour" value={m.color} onChange={(color) => put({ color })} />
      <Slide label="Roughness" value={v.roughness} onChange={(roughness) => put({ roughness })} />
      <Slide label="Metal" value={v.metalness} onChange={(metalness) => put({ metalness })} />
      <Slide label="Opacity" value={v.opacity} onChange={(opacity) => put({ opacity })} />
      <Choice
        label="Picture"
        value={m.map?.media ?? ""}
        options={[{ value: "", label: "None" }, ...surfaces.map((x) => ({ value: x.id, label: x.kind === "video" ? `${x.name} (clip)` : x.name }))]}
        onChange={(id) => {
          const x = surfaces.find((s) => s.id === id);
          put({ map: x ? { media: x.id, type: x.kind as "image" | "video", repeat: m.map?.repeat ?? [1, 1] } : undefined });
        }}
      />
      {m.map && (
        <Row label="Repeat">
          <div className="grid grid-cols-2 gap-1">
            {[0, 1].map((i) => (
              <Num key={i} label={i ? "Repeat up" : "Repeat across"} mark={i ? "↕" : "↔"} value={m.map!.repeat[i]} min={0.1} max={200} step={1} onChange={(n) => put({ map: { ...m.map!, repeat: m.map!.repeat.map((r, j) => (j === i ? n : r)) as [number, number] } })} />
            ))}
          </div>
        </Row>
      )}
      <div className="flex gap-1">
        <Button size="xs" variant="outline" className="flex-1" onClick={() => openMake({ make: "texture", target: o.id })}>
          <Sparkles /> Make a texture
        </Button>
        <Button size="xs" variant="outline" className="flex-1" onClick={() => openMake({ make: "video", target: o.id })}>
          <Sparkles /> Make a clip
        </Button>
      </div>
    </Section>
  );
}

function LightPanel({ c, set }: { c: Components; set: Set_ }) {
  const l = c.light!;
  return (
    <Section title="Light" onRemove={() => set("light", undefined)}>
      <Choice label="Kind" value={l.type} options={[{ value: "point", label: "Bulb (all around)" }, { value: "spot", label: "Spot (a cone, down)" }, { value: "directional", label: "Sun (from one side)" }].filter((x) => (LIGHTS as readonly string[]).includes(x.value))} onChange={(v) => set("light", { ...l, type: v as "point" })} />
      <Color label="Colour" value={l.color} onChange={(color) => set("light", { ...l, color })} />
      <Slide label="Brightness" max={100} step={0.5} value={l.intensity} onChange={(intensity) => set("light", { ...l, intensity })} />
      {l.type !== "directional" && <NumRow label="Reaches" unit="m" step={1} min={0} max={LIMITS.size} value={l.distance} onChange={(distance) => set("light", { ...l, distance })} />}
      {l.type === "spot" && <NumRow label="Cone" unit="°" step={1} min={1} max={89} value={l.angle} onChange={(angle) => set("light", { ...l, angle })} />}
      <Check label="Casts shadows" checked={l.castShadow} onChange={(castShadow) => set("light", { ...l, castShadow })} />
    </Section>
  );
}

function AudioPanel({ c, set }: { c: Components; set: Set_ }) {
  const media = useEditor((e) => e.media);
  const a = c.audio!;
  const sounds = media.filter((m) => m.kind === "audio" && m.status === "done");
  return (
    <Section title="Sound" onRemove={() => set("audio", undefined)}>
      <Choice label="File" value={a.media} options={sounds.map((m) => ({ value: m.id, label: m.name }))} onChange={(v) => set("audio", { ...a, media: v })} />
      <Slide label="Volume" value={a.volume} onChange={(volume) => set("audio", { ...a, volume })} />
      <NumRow label="Heard within" unit="m" step={1} min={0} max={LIMITS.size} value={a.distance} onChange={(distance) => set("audio", { ...a, distance })} />
      <Check label="Repeats" checked={a.loop} onChange={(loop) => set("audio", { ...a, loop })} />
      <Check label="Starts with the game" checked={a.autoplay} onChange={(autoplay) => set("audio", { ...a, autoplay })} />
      <p className="text-xs text-muted-foreground">0 m: heard everywhere.</p>
    </Section>
  );
}

function BehaviourPanel({ b, onChange }: { b: Behaviour; onChange: (b: Behaviour | null) => void }) {
  const put = (k: string, v: number | string | Vec3) => onChange({ ...b, params: { ...b.params, [k]: v } });
  return (
    <Section title={BEHAVIOURS[b.type].label} onRemove={() => onChange(null)}>
      <p className="text-xs text-muted-foreground">{BEHAVIOURS[b.type].hint}.</p>
      {Object.entries(paramsOf(b.type)).map(([k, p]) => {
        const v = b.params[k] ?? p.default;
        if (p.kind === "number") return <NumRow key={k} label={p.label} value={Number(v)} min={p.min} max={p.max} unit={p.unit} onChange={(n) => put(k, n)} />;
        if (p.kind === "choice") return <Choice key={k} label={p.label} value={String(v)} options={p.options} onChange={(s) => put(k, s)} />;
        if (p.kind === "vec3") return <VecRow key={k} label={p.label} value={v as Vec3} onChange={(n) => put(k, n)} />;
        return <TextRow key={k} label={p.label} value={String(v)} max={LIMITS.text} long onChange={(s) => put(k, s)} />;
      })}
    </Section>
  );
}

function AddComponent({ o, set }: { o: SceneObject; set: Set_ }) {
  const store = useEditorStore();
  const media = useEditor((e) => e.media);
  const c = o.components;
  const sound = media.find((m) => m.kind === "audio" && m.status === "done");
  const items: { label: string; on: boolean; run: () => void }[] = [
    {
      label: "Physics",
      on: !c.body && !!c.mesh,
      run: () => store.getState().update([o.id], (x) => ({ ...x, components: { ...x.components, body: { ...DEFAULT_BODY }, collider: {}, trigger: undefined } })),
    },
    { label: "Joint", on: !c.joint && c.body?.type === "dynamic", run: () => set("joint", { type: "hinge", to: null, axis: "x", anchor: [0, c.mesh?.size[1] ?? 1, 0] }) },
    {
      label: "Script",
      on: !c.script,
      run: () => {
        set("script", { code: STARTER_SCRIPT, enabled: true });
        store.setState({ dock: { kind: "script", id: o.id } });
      },
    },
    {
      label: "Animation",
      on: !c.animation,
      run: () => {
        set("animation", { duration: 2, repeat: "loop", autoplay: true, keys: [{ t: 0, position: o.position, rotation: o.rotation, scale: o.scale }] });
        store.setState({ dock: { kind: "animation", id: o.id } });
      },
    },
    { label: "Light", on: !c.light, run: () => set("light", { ...DEFAULT_LIGHT }) },
    { label: "Particles", on: !c.particles, run: () => set("particles", { preset: "fire", color: "#ffffff", amount: 1, size: 1 }) },
    { label: "Sound", on: !c.audio, run: () => (sound ? set("audio", { media: sound.id, volume: 0.8, loop: true, autoplay: true, distance: 15 }) : void toast.error("Upload a sound first (Library, My files).")) },
    { label: "Camera", on: !c.camera && !c.mesh, run: () => set("camera", { fov: 50, order: 1 }) },
  ];
  const more = (c.behaviours?.length ?? 0) < LIMITS.behaviours;
  return (
    <div className="grid grid-cols-2 gap-1 p-3">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="outline" disabled={!more}>
            <Plus /> Behaviour
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          {BEHAVIOUR_TYPES.filter((t) => !c.behaviours?.some((b) => b.type === t)).map((t) => (
            <DropdownMenuItem key={t} className="flex-col items-start gap-0" onSelect={() => set("behaviours", [...(c.behaviours ?? []), newBehaviour(t)])}>
              <span>{BEHAVIOURS[t].label}</span>
              <span className="text-xs text-muted-foreground">{BEHAVIOURS[t].hint}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="outline">
            <Plus /> Ability
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          {items
            .filter((i) => i.on)
            .map((i) => (
              <DropdownMenuItem key={i.label} onSelect={i.run}>
                {i.label}
              </DropdownMenuItem>
            ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

const PLAYER_LABEL = { first: "First person", third: "Third person", orbit: "Nobody: just look around" } as const;

function ScenePanel() {
  const store = useEditorStore();
  const { environment: env, game, effects: fx } = useEditor((e) => e.scene);
  const put = <K extends "environment" | "game" | "effects">(k: K, set: Partial<ReturnType<typeof store.getState>["scene"][K]>) => store.getState().change((s) => ({ ...s, [k]: { ...s[k], ...set } }), `scene:${k}:${Object.keys(set)[0]}`);
  return (
    <>
      <p className="border-b px-3 py-3 text-sm font-medium">Scene</p>
      <Section title="Surroundings">
        <Choice label="Sky" value={env.sky} options={SKIES} onChange={(v) => put("environment", { sky: v as "day" })} />
        <Color label="Ground" value={env.groundColor} onChange={(groundColor) => put("environment", { groundColor })} />
        <NumRow label="Ground size" unit="m" step={10} min={10} max={LIMITS.groundSize} value={env.groundSize} onChange={(groundSize) => put("environment", { groundSize })} />
        <Check label="Fog" checked={env.fog} onChange={(fog) => put("environment", { fog })} />
      </Section>
      <Section title="Picture">
        <Choice label="Quality" value={fx.quality} options={QUALITIES} onChange={(v) => put("effects", { quality: v as "low" })} />
        <Slide label="Glow" max={2} step={0.05} value={fx.bloom} onChange={(bloom) => put("effects", { bloom })} />
        <Check label="Soft shadows in corners" checked={fx.ao} onChange={(ao) => put("effects", { ao })} />
        <Check label="Darker edges" checked={fx.vignette} onChange={(vignette) => put("effects", { vignette })} />
      </Section>
      <Section title="Player">
        <Choice label="View" value={game.player} options={PLAYERS.map((v) => ({ value: v, label: PLAYER_LABEL[v] }))} onChange={(v) => put("game", { player: v as "first" })} />
        {game.player !== "orbit" && (
          <>
            <NumRow label="Walks at" unit="m/s" min={0.5} max={30} value={game.speed} onChange={(speed) => put("game", { speed })} />
            <NumRow label="Jumps at" unit="m/s" min={0} max={30} value={game.jump} onChange={(jump) => put("game", { jump })} />
            <NumRow label="Gravity" unit="m/s²" min={0} max={50} value={game.gravity} onChange={(gravity) => put("game", { gravity })} />
            {game.start ? (
              <>
                <VecRow label="Starts at (m)" value={game.start} min={-LIMITS.coord} max={LIMITS.coord} onChange={(start) => put("game", { start })} />
                <NumRow label="Looks to" unit="°" step={15} min={-360} max={360} value={game.heading} onChange={(heading) => put("game", { heading })} />
              </>
            ) : (
              <p className="text-xs text-muted-foreground">Starts just south of everything.</p>
            )}
            <div className="flex gap-1">
              <Button size="xs" variant="outline" className="flex-1" onClick={() => put("game", { start: store.getState().view?.centre() ?? [0, 0, 0] })}>
                Start where I look
              </Button>
              {game.start && (
                <Button size="xs" variant="ghost" onClick={() => put("game", { start: null })}>
                  Reset
                </Button>
              )}
            </div>
          </>
        )}
      </Section>
      <Section title="Rules" closed>
        <NumRow label="Lives" step={1} min={1} max={99} value={game.lives} onChange={(v) => put("game", { lives: Math.round(v) })} />
        <NumRow label="Points to win" step={1} min={0} max={100000} value={game.targetScore} onChange={(targetScore) => put("game", { targetScore })} />
        <NumRow label="Time limit" unit="s" step={10} min={0} max={36000} value={game.timeLimit} onChange={(timeLimit) => put("game", { timeLimit })} />
        <TextRow label="Shown before it starts" value={game.intro} max={LIMITS.text} long onChange={(intro) => put("game", { intro })} />
        <p className="text-xs text-muted-foreground">0: no points needed, no time limit.</p>
      </Section>
    </>
  );
}
