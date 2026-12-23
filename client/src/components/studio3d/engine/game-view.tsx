import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Canvas, advance, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls, PerformanceMonitor } from "@react-three/drei";
import { sceneBox } from "@backend/lib/studio3d/scene-math";
import type { GameBundle, Scene } from "@backend/lib/studio3d/scene-types";
import { cameraPath } from "./camera-path";
import { EngineContext, newEngine, useEngine } from "./context";
import { Controls, GAME_KEYS } from "./controls";
import { DPR, Effects, World } from "./environment";
import { buildNav } from "./nav";
import { SceneObjects } from "./objects";
import { startScripts } from "./script-host";
import { Sim, type Hud } from "./sim";
import { Sounds } from "./sounds";
import "./game.css";

/**
 * 3D Studio · Play: a scene running as a game. The same in the editor, on the play page and in a downloaded build.
 * Desktop: click to look around with the mouse, WASD or arrows to move, Shift to run, Space to jump, E to use, Esc to
 * let go of the mouse. Touch: a thumb stick, drag to look, buttons to jump and use.
 */

type State = "loading" | "ready" | "playing" | "paused";
const isTouch = () => window.matchMedia("(pointer: coarse)").matches;

export function GameView({ bundle, onExit, onLog, record }: { bundle: GameBundle; onExit?: () => void; onLog?: (log: Hud["log"]) => void; record?: number }) {
  // each round starts from the scene as it was designed
  const [round, setRound] = useState(0);
  return <Round key={round} first={round === 0} bundle={bundle} onExit={onExit} onLog={onLog} record={record} onAgain={() => setRound((r) => r + 1)} />;
}

function Round({ bundle, first, onExit, onLog, record, onAgain }: { bundle: GameBundle; first: boolean; onExit?: () => void; onLog?: (log: Hud["log"]) => void; record?: number; onAgain: () => void }) {
  const { scene, files, title } = bundle;
  const engine = useMemo(() => newEngine(files, false), [files]);
  const controls = useMemo(() => new Controls(), []);
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<State>("loading");
  const [hud, setHud] = useState<Hud | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [touch] = useState(isTouch);
  const orbit = scene.game.player === "orbit";
  const over = hud && hud.phase !== "playing";
  const running = state === "playing" && !over;

  const begin = useCallback(() => {
    setState("playing");
    box.current?.focus();
    // no pointer lock (a browser that refuses it, a second try right after Esc): dragging still looks around
    if (!orbit && !touch) void Promise.resolve(box.current?.querySelector("canvas")?.requestPointerLock()).catch(() => undefined);
  }, [orbit, touch]);

  useEffect(() => {
    if (over && document.pointerLockElement) document.exitPointerLock();
  }, [over]);

  useEffect(() => {
    if (!running) return;
    const down = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest?.("input, textarea, [contenteditable]")) return;
      if (GAME_KEYS.has(e.code)) e.preventDefault();
      controls.down(e.code);
    };
    const up = (e: KeyboardEvent) => controls.up(e.code);
    const blur = () => controls.releaseAll();
    let held = !!document.pointerLockElement;
    const lock = () => {
      if (document.pointerLockElement) held = true;
      else if (held) {
        held = false;
        controls.releaseAll();
        setState("paused");
      }
    };
    const move = (e: MouseEvent) => {
      if (!orbit && (document.pointerLockElement || (e.buttons & 1 && !touch))) controls.look(e.movementX, e.movementY);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    document.addEventListener("pointerlockchange", lock);
    window.addEventListener("mousemove", move);
    return () => {
      controls.releaseAll();
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
      document.removeEventListener("pointerlockchange", lock);
      window.removeEventListener("mousemove", move);
    };
  }, [running, controls, orbit, touch]);

  const log = hud?.log;
  useEffect(() => {
    if (log?.length) onLog?.(log);
  }, [log, onLog]);

  // a computer that can't keep up draws fewer pixels until it can (and more again when there is room)
  const [least, most] = DPR[scene.effects.quality];
  const best = Math.min(most, Math.max(least, window.devicePixelRatio));
  const [share, setShare] = useState(1);
  const sharp = best * share;

  const { game } = scene;
  const rules = [game.targetScore ? `Collect ${game.targetScore} points` : "", game.timeLimit ? `${clock(game.timeLimit)} on the clock` : ""].filter(Boolean).join(" · ");
  const keys = orbit ? "Drag to look around · scroll to move closer" : touch ? "Left thumb to move · drag to look around" : "WASD to move · mouse to look · Shift to run · Space to jump · E to use · Esc to stop";
  return (
    <div className="g3d" ref={box} tabIndex={-1} style={{ outline: "none" }}>
      <EngineContext.Provider value={engine}>
        <Canvas shadows dpr={record ? 1 : sharp} frameloop={record ? "never" : "always"} camera={{ fov: 70, near: 0.05, far: 5000, position: [0, 2, 8] }} gl={{ antialias: true, preserveDrawingBuffer: !!record }} onCreated={({ gl }) => (gl.shadowMap.type = THREE.PCFShadowMap)}>
          {!record && (
            <PerformanceMonitor
              ms={300}
              iterations={6}
              bounds={() => [38, 55]}
              onDecline={() => setShare((v) => Math.max(0.6, v - 0.15))}
              onIncline={() => setShare((v) => Math.min(1, v + 0.1))}
              flipflops={4}
              onFallback={() => setShare(0.7)}
            />
          )}
          <World env={scene.environment} quality={scene.effects.quality} />
          <Suspense fallback={null}>
            <SceneObjects objects={scene.objects} />
            <Running
              scene={scene}
              controls={controls}
              playing={running}
              record={record}
              onReady={() => {
                if (!record) setState(first ? "ready" : "playing");
              }}
              onFail={setFailed}
              onHud={setHud}
            />
          </Suspense>
          <Effects fx={scene.effects} />
        </Canvas>
      </EngineContext.Provider>

      {!record && (
        <>
          {hud && state !== "loading" && state !== "ready" && (
            <div className="g3d-hud">
              <div className="g3d-stats">
                {(game.targetScore > 0 || hud.score !== 0) && (
                  <span>
                    {hud.score}
                    {game.targetScore ? ` / ${game.targetScore}` : ""} points
                  </span>
                )}
                {hud.lives < game.lives && <span>{hud.lives === 1 ? "1 life" : `${hud.lives} lives`}</span>}
                {game.timeLimit > 0 && <Clock left={game.timeLimit - hud.time} />}
              </div>
              {running && game.player === "first" && <div className="g3d-aim" />}
              {hud.message && (
                <div className="g3d-message" role="status">
                  {hud.message}
                </div>
              )}
              {hud.prompt && (
                <div className="g3d-prompt">
                  {!touch && <kbd>E</kbd>}
                  {hud.prompt}
                </div>
              )}
            </div>
          )}
          {running && touch && !orbit && <TouchPad controls={controls} canUse={!!hud?.prompt} />}
          {(!running || failed) && (
            <div className="g3d-cover">
              <h1>{failed ? "This scene can't be played here" : over ? hud.ending : title}</h1>
              {failed ? (
                <p>{failed}</p>
              ) : over ? (
                <p>
                  {hud.score ? `${hud.score} points in ` : "In "}
                  {clock(hud.time)}
                </p>
              ) : (
                <>
                  {state !== "paused" && game.intro && <p>{game.intro}</p>}
                  {rules && <p>{rules}</p>}
                  <p>{keys}</p>
                </>
              )}
              {!failed && (
                <button type="button" autoFocus onClick={over ? onAgain : begin} disabled={state === "loading"}>
                  {state === "loading" ? "Loading…" : over ? "Play again" : state === "paused" ? "Go on" : "Play"}
                </button>
              )}
              {state === "paused" && !over && (
                <button type="button" className="g3d-quiet" onClick={onAgain}>
                  Start again
                </button>
              )}
              {onExit && (
                <button type="button" className="g3d-quiet" onClick={onExit}>
                  Back to the editor
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

const clock = (s: number) => `${Math.floor(Math.max(0, s) / 60)}:${String(Math.floor(Math.max(0, s) % 60)).padStart(2, "0")}`;
function Clock({ left }: { left: number }) {
  return <span>{clock(Math.ceil(left))}</span>;
}

/** The person seen in third person. */
function Avatar({ sim }: { sim: Sim }) {
  const body = useRef<THREE.Group>(null);
  const last = useRef(new THREE.Vector3());
  const stride = useRef(0);
  useFrame((_, dt) => {
    const g = body.current;
    if (!g) return;
    const go = sim.feet.clone().sub(last.current).setY(0);
    last.current.copy(sim.feet);
    g.position.copy(sim.feet);
    const speed = go.length() / Math.max(dt, 1e-3);
    if (speed > 0.3 && speed < 40) {
      const want = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(-go.x, -go.z));
      g.quaternion.slerp(want, Math.min(1, dt * 12));
      stride.current += dt * Math.min(speed, 10) * 2.6;
    }
    const swing = speed > 0.3 ? Math.sin(stride.current) * 0.6 : 0;
    for (const c of g.children) if (c.userData.limb) c.rotation.x = swing * (c.userData.limb as number);
  });
  const limb = (x: number, y: number, side: number, long: number, color: string) => (
    <group position={[x, y, 0]} userData={{ limb: side }}>
      <mesh castShadow position={[0, -long / 2, 0]}>
        <capsuleGeometry args={[0.075, long - 0.15, 4, 10]} />
        <meshStandardMaterial color={color} roughness={0.8} />
      </mesh>
    </group>
  );
  return (
    <group ref={body}>
      <mesh castShadow position={[0, 1.08, 0]} scale={[1, 1, 0.7]}>
        <capsuleGeometry args={[0.2, 0.36, 6, 14]} />
        <meshStandardMaterial color="#3f6fb5" roughness={0.8} />
      </mesh>
      <mesh castShadow position={[0, 1.58, 0]}>
        <sphereGeometry args={[0.15, 20, 16]} />
        <meshStandardMaterial color="#d9a47c" roughness={0.7} />
      </mesh>
      {limb(-0.27, 1.32, 1, 0.6, "#3f6fb5")}
      {limb(0.27, 1.32, -1, 0.6, "#3f6fb5")}
      {limb(-0.1, 0.82, -1, 0.82, "#2b303b")}
      {limb(0.1, 0.82, 1, 0.82, "#2b303b")}
    </group>
  );
}

type RecordWindow = Window & { studio3d?: { ready: Promise<void>; frame: (t: number) => Promise<void> } };

/** Mounted once everything in the scene is there: builds the game and moves it on. */
function Running({ scene, controls, playing, record, onReady, onFail, onHud }: { scene: Scene; controls: Controls; playing: boolean; record?: number; onReady: () => void; onFail: (why: string) => void; onHud: (h: Hud) => void }) {
  const engine = useEngine();
  const get = useThree((s) => s.get);
  const [sim, setSim] = useState<Sim | null>(null);
  const sounds = useRef<Sounds | null>(null);
  const shown = useRef({ version: -1, second: -1 });
  const latest = useRef({ onReady, onFail });
  useEffect(() => {
    latest.current = { onReady, onFail };
  });

  useEffect(() => {
    let alive = true;
    let made: Sim | null = null;
    // the recording has no player: the camera goes its own way
    const as = record ? { ...scene, game: { ...scene.game, player: "orbit" as const, timeLimit: 0 } } : scene;
    (async () => {
      const s = (made = await Sim.create(as, engine.nodes, { onSound: (id, on) => sounds.current?.play(id, on) }));
      if (!alive) return s.dispose();
      const sources = s.scriptSources();
      const ground = get().scene.getObjectByName("ground") as THREE.Mesh | undefined;
      const [scripts, nav] = await Promise.all([
        sources.length ? startScripts(s.worldForScripts(), sources) : null,
        s.needsNav && ground ? buildNav([ground, ...s.standing()], scene.environment.groundSize).catch((e) => (console.warn("[3d] no map for walking:", e), null)) : null,
      ]);
      if (!alive) {
        scripts?.host.dispose();
        nav?.dispose();
        return s.dispose();
      }
      s.nav = nav;
      if (scripts) {
        s.scripts = scripts.host;
        s.obey(scripts.first);
      }
      setSim(s);
      latest.current.onReady();
    })().catch((e: Error) => alive && latest.current.onFail(e.message));
    return () => {
      alive = false;
      made?.dispose();
    };
  }, [scene, engine, get, record]);

  // sounds wait for the first click: browsers don't allow any before it
  const [heard, setHeard] = useState(false);
  if (playing && !heard) setHeard(true);
  useEffect(() => {
    if (!heard || !sim || record) return;
    const s = new Sounds(get().camera, scene.objects, engine.nodes, engine.files);
    sounds.current = s;
    return () => {
      s.dispose();
      sounds.current = null;
    };
  }, [heard, sim, scene, engine, get, record]);

  const start = useMemo(() => {
    const b = sceneBox(scene.objects);
    if (!b) return { at: new THREE.Vector3(0, 1, 0), radius: 6 };
    const [min, max] = [new THREE.Vector3(...b.min), new THREE.Vector3(...b.max)];
    return { at: min.clone().add(max).multiplyScalar(0.5), radius: Math.max(3, min.distanceTo(max) / 2) };
  }, [scene]);
  const orbit = scene.game.player === "orbit" && !record;
  useEffect(() => {
    if (!orbit) return;
    get().camera.position.set(start.at.x + start.radius * 0.9, start.at.y + start.radius, start.at.z + start.radius * 1.5);
  }, [orbit, start, get]);

  useEffect(() => {
    if (!record || !sim) return;
    const path = cameraPath(scene);
    const camera = get().camera as THREE.PerspectiveCamera;
    let last = 0;
    // pictures and shaders arrive over a few frames: draw some before the first one counts
    const ready = (async () => {
      path(0, camera);
      for (let i = 0; i < 20; i++) {
        advance(i * 1e-4);
        await new Promise((r) => setTimeout(r, 50));
      }
    })();
    const seek = (v: HTMLVideoElement, t: number) =>
      new Promise<void>((resolve) => {
        if (!Number.isFinite(v.duration) || v.duration <= 0) return resolve();
        v.pause();
        const timer = setTimeout(resolve, 3000);
        v.addEventListener("seeked", () => (clearTimeout(timer), resolve()), { once: true });
        v.currentTime = t % v.duration;
      });
    (window as RecordWindow).studio3d = {
      ready,
      frame: async (t) => {
        await Promise.all([...engine.videos].map((v) => seek(v, t)));
        const dt = Math.max(0, t - last);
        last = t;
        sim.step(dt, controls.take());
        await sim.runScripts(dt, true);
        path(t / record, camera);
        advance(0.01 + t);
      },
    };
    return () => {
      delete (window as RecordWindow).studio3d;
    };
  }, [record, sim, scene, engine, get, controls]);

  useFrame(({ camera }, dt) => {
    if (!sim || record) return;
    if (playing) {
      sim.step(Math.min(dt, 0.1), controls.take());
      void sim.runScripts(dt);
    }
    if (!orbit) sim.aim(camera);
    // the page is only drawn again when there is something new to show
    const second = Math.floor(sim.hud.time);
    if (shown.current.version !== sim.hudVersion || shown.current.second !== second) {
      shown.current = { version: sim.hudVersion, second };
      onHud({ ...sim.hud });
    }
  });

  return (
    <>
      {orbit && <OrbitControls makeDefault target={start.at} maxPolarAngle={Math.PI / 2 - 0.02} minDistance={0.5} maxDistance={2000} />}
      {sim && !record && scene.game.player === "third" && <Avatar sim={sim} />}
    </>
  );
}

function TouchPad({ controls, canUse }: { controls: Controls; canUse: boolean }) {
  const [knob, setKnob] = useState({ x: 0, y: 0 });
  const looking = useRef<{ id: number; x: number; y: number } | null>(null);
  const push = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    let x = (e.clientX - r.left - r.width / 2) / (r.width / 2);
    let y = (e.clientY - r.top - r.height / 2) / (r.height / 2);
    const far = Math.hypot(x, y);
    if (far > 1) [x, y] = [x / far, y / far];
    controls.push(x, y);
    setKnob({ x, y });
  };
  const letGo = () => {
    controls.push(0, 0);
    setKnob({ x: 0, y: 0 });
  };
  return (
    <>
      <div
        className="g3d-look"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          looking.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
        }}
        onPointerMove={(e) => {
          const l = looking.current;
          if (l?.id !== e.pointerId) return;
          controls.look(e.clientX - l.x, e.clientY - l.y, true);
          looking.current = { id: l.id, x: e.clientX, y: e.clientY };
        }}
        onPointerUp={() => (looking.current = null)}
        onPointerCancel={() => (looking.current = null)}
      />
      <div
        className="g3d-stick"
        aria-label="Move"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          push(e);
        }}
        onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && push(e)}
        onPointerUp={letGo}
        onPointerCancel={letGo}
      >
        <i style={{ transform: `translate(${knob.x * 42}px, ${knob.y * 42}px)` }} />
      </div>
      <div className="g3d-keys">
        {canUse && (
          <button type="button" onPointerDown={() => controls.interact()}>
            Use
          </button>
        )}
        <button type="button" onPointerDown={() => controls.jump(true)} onPointerUp={() => controls.jump(false)} onPointerCancel={() => controls.jump(false)}>
          Jump
        </button>
      </div>
    </>
  );
}
