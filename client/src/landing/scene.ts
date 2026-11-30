import * as THREE from "three";

/**
 * The 3D world behind the landing page: a starfield, a breathing wave of light below the camera, a helix of
 * floating "slides" (the frames a video is made of) and a set of rings that gather for the final call to action.
 * `setProgress(0..1)` is driven by the page scroll, so the camera travels through the story.
 */

const SLIDES = [
  { kicker: "SLIDE 01", title: "Coffee, on", accent: "autopilot.", from: "#2a1b5c", to: "#0b0a1f" },
  { kicker: "SLIDE 02", title: "Order in", accent: "one tap.", from: "#0f3a4a", to: "#080d1a" },
  { kicker: "SLIDE 03", title: "3h saved", accent: "every week.", from: "#3b1640", to: "#0d0816" },
  { kicker: "SLIDE 04", title: "Your team,", accent: "caffeinated.", from: "#1d2c5c", to: "#0a0b18" },
  { kicker: "SLIDE 05", title: "Ship it", accent: "anywhere.", from: "#173d33", to: "#07110f" },
  { kicker: "SLIDE 06", title: "Type an", accent: "idea.", from: "#402a12", to: "#120b06" },
  { kicker: "SLIDE 07", title: "Watch it", accent: "move.", from: "#251a55", to: "#09081a" },
];

function slideTexture(s: (typeof SLIDES)[number], i: number) {
  const c = document.createElement("canvas");
  c.width = 640;
  c.height = 360;
  const g = c.getContext("2d")!;
  const bg = g.createLinearGradient(0, 0, 640, 360);
  bg.addColorStop(0, s.from);
  bg.addColorStop(1, s.to);
  g.fillStyle = bg;
  g.fillRect(0, 0, 640, 360);
  // soft light pool
  const glow = g.createRadialGradient(520, 60, 10, 520, 60, 300);
  glow.addColorStop(0, "rgba(167,139,250,0.45)");
  glow.addColorStop(1, "rgba(167,139,250,0)");
  g.fillStyle = glow;
  g.fillRect(0, 0, 640, 360);
  g.fillStyle = "rgba(196,181,253,0.9)";
  g.font = "600 18px 'Geist Variable', system-ui, sans-serif";
  g.fillText(s.kicker, 44, 76);
  g.fillStyle = "#ffffff";
  g.font = "700 54px 'Geist Variable', system-ui, sans-serif";
  g.fillText(s.title, 44, 150);
  const tg = g.createLinearGradient(44, 0, 420, 0);
  tg.addColorStop(0, "#a78bfa");
  tg.addColorStop(1, "#22d3ee");
  g.fillStyle = tg;
  g.fillText(s.accent, 44, 214);
  // little chart / chips so every frame reads as a designed slide
  for (let b = 0; b < 7; b++) {
    const h = 20 + ((b * 37 + i * 23) % 70);
    g.fillStyle = b % 2 ? "rgba(34,211,238,0.75)" : "rgba(167,139,250,0.85)";
    g.fillRect(44 + b * 30, 320 - h, 18, h);
  }
  g.strokeStyle = "rgba(255,255,255,0.18)";
  g.lineWidth = 2;
  g.strokeRect(1, 1, 638, 358);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

export function createScene(canvas: HTMLCanvasElement, opts: { reducedMotion: boolean }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x07060f, 0.028);
  const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 300);
  camera.position.set(0, 0.6, 14);

  // ── starfield ────────────────────────────────────────────────────────────
  const STARS = 2200;
  const starPos = new Float32Array(STARS * 3);
  const starCol = new Float32Array(STARS * 3);
  const violet = new THREE.Color("#a78bfa");
  const cyan = new THREE.Color("#22d3ee");
  const white = new THREE.Color("#ffffff");
  for (let i = 0; i < STARS; i++) {
    const r = 25 + Math.random() * 70;
    const th = Math.random() * Math.PI * 2;
    const ph = Math.acos(2 * Math.random() - 1);
    starPos.set([r * Math.sin(ph) * Math.cos(th), r * Math.cos(ph) * 0.6, r * Math.sin(ph) * Math.sin(th) - 20], i * 3);
    const col = Math.random() < 0.5 ? violet.clone().lerp(white, Math.random() * 0.5) : cyan.clone().lerp(white, Math.random() * 0.6);
    starCol.set([col.r, col.g, col.b], i * 3);
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
  starGeo.setAttribute("color", new THREE.BufferAttribute(starCol, 3));
  const stars = new THREE.Points(
    starGeo,
    new THREE.PointsMaterial({ size: 0.12, vertexColors: true, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending }),
  );
  scene.add(stars);

  // ── wave of light (a grid of points that breathes) ────────────────────────
  const W = 110;
  const D = 70;
  const wavePos = new Float32Array(W * D * 3);
  const waveCol = new Float32Array(W * D * 3);
  for (let x = 0; x < W; x++)
    for (let z = 0; z < D; z++) {
      const i = (x * D + z) * 3;
      wavePos[i] = (x - W / 2) * 0.55;
      wavePos[i + 1] = 0;
      wavePos[i + 2] = -z * 0.55 + 6;
      const c = violet.clone().lerp(cyan, x / W);
      waveCol.set([c.r, c.g, c.b], i);
    }
  const waveGeo = new THREE.BufferGeometry();
  waveGeo.setAttribute("position", new THREE.BufferAttribute(wavePos, 3));
  waveGeo.setAttribute("color", new THREE.BufferAttribute(waveCol, 3));
  const wave = new THREE.Points(
    waveGeo,
    new THREE.PointsMaterial({ size: 0.07, vertexColors: true, transparent: true, opacity: 0.75, depthWrite: false, blending: THREE.AdditiveBlending }),
  );
  wave.position.y = -5.2;
  scene.add(wave);

  // ── helix of floating slides ─────────────────────────────────────────────
  const helix = new THREE.Group();
  const frames: THREE.Group[] = [];
  const frameGeo = new THREE.PlaneGeometry(3.6, 2.025);
  const edgeGeo = new THREE.EdgesGeometry(frameGeo);
  SLIDES.forEach((s, i) => {
    const f = new THREE.Group();
    // a front and a back face, so the slide never reads mirrored when it turns away
    const map = slideTexture(s, i);
    const front = new THREE.Mesh(frameGeo, new THREE.MeshBasicMaterial({ map, transparent: true, opacity: 0.92 }));
    const back = new THREE.Mesh(frameGeo, new THREE.MeshBasicMaterial({ map, transparent: true, opacity: 0.92 }));
    back.rotation.y = Math.PI;
    f.add(front, back);
    f.add(new THREE.LineSegments(edgeGeo, new THREE.LineBasicMaterial({ color: i % 2 ? 0x22d3ee : 0xa78bfa, transparent: true, opacity: 0.7 })));
    const a = (i / SLIDES.length) * Math.PI * 2;
    f.position.set(Math.cos(a) * 7.5, (i - SLIDES.length / 2) * 0.9, Math.sin(a) * 7.5 - 8);
    f.lookAt(0, f.position.y, -8);
    f.rotateY(Math.PI);
    f.userData = { a, y: f.position.y, phase: Math.random() * Math.PI * 2 };
    helix.add(f);
    frames.push(f);
  });
  scene.add(helix);

  // ── rings that gather at the end ─────────────────────────────────────────
  const rings = new THREE.Group();
  for (let i = 0; i < 6; i++) {
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(2.2 + i * 1.15, 0.012 + i * 0.002, 8, 180),
      new THREE.MeshBasicMaterial({ color: i % 2 ? 0x22d3ee : 0xa78bfa, transparent: true, opacity: 0.55 - i * 0.06, blending: THREE.AdditiveBlending }),
    );
    ring.rotation.x = Math.PI / 2.4;
    ring.userData = { speed: 0.08 + i * 0.035 };
    rings.add(ring);
  }
  rings.position.set(0, -1, -30);
  scene.add(rings);

  // a glowing core the rings orbit
  const core = new THREE.Mesh(
    new THREE.IcosahedronGeometry(1.1, 1),
    new THREE.MeshBasicMaterial({ color: 0xa78bfa, wireframe: true, transparent: true, opacity: 0.6 }),
  );
  rings.add(core);

  // ── interaction ──────────────────────────────────────────────────────────
  let progress = 0;
  let eased = 0;
  const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
  const onPointer = (e: PointerEvent) => {
    pointer.tx = (e.clientX / window.innerWidth) * 2 - 1;
    pointer.ty = (e.clientY / window.innerHeight) * 2 - 1;
  };
  window.addEventListener("pointermove", onPointer, { passive: true });

  const resize = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.fov = w < 768 ? 70 : 55;
    camera.updateProjectionMatrix();
  };
  resize();
  window.addEventListener("resize", resize);

  const clock = new THREE.Clock();
  const tmp = new THREE.Vector3();
  let raf = 0;
  let running = true;
  const render = () => {
    const t = clock.getElapsedTime();
    eased += (progress - eased) * 0.06;
    pointer.x += (pointer.tx - pointer.x) * 0.05;
    pointer.y += (pointer.ty - pointer.y) * 0.05;

    // the wave breathes
    const pos = waveGeo.attributes.position as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    for (let i = 0; i < arr.length; i += 3) {
      const x = arr[i];
      const z = arr[i + 2];
      arr[i + 1] = Math.sin(x * 0.35 + t * 0.9) * 0.45 + Math.cos(z * 0.3 + t * 0.7) * 0.45 + Math.sin((x + z) * 0.12 + t * 0.5) * 0.6;
    }
    pos.needsUpdate = true;

    // the slides orbit and float; scroll spins the helix
    helix.rotation.y = t * 0.05 + eased * Math.PI * 1.6;
    frames.forEach((f) => {
      f.position.y = f.userData.y + Math.sin(t * 0.8 + f.userData.phase) * 0.25;
      // slides fade out as the camera gets close, so it never flies "through" one
      f.getWorldPosition(tmp);
      const fade = Math.min(1, Math.max(0, (tmp.distanceTo(camera.position) - 4) / 6));
      f.children.forEach((m) => (((m as THREE.Mesh).material as THREE.Material).opacity = fade * (m instanceof THREE.LineSegments ? 0.7 : 0.92)));
      f.visible = fade > 0.01;
    });
    stars.rotation.y = t * 0.01 + eased * 0.6;

    rings.children.forEach((r) => {
      if (r !== core) r.rotation.z = t * (r.userData.speed as number);
    });
    core.rotation.set(t * 0.3, t * 0.4, 0);

    // camera travels through the story: from the front, down past the wave, into the rings
    const camZ = 14 - eased * 34;
    camera.position.set(pointer.x * 1.2, 0.6 - Math.sin(eased * Math.PI) * 1.8 - pointer.y * 0.6, camZ);
    camera.lookAt(0, -0.5 - eased * 0.8, camZ - 14);

    renderer.render(scene, camera);
    if (running && !opts.reducedMotion) raf = requestAnimationFrame(render);
  };
  render();
  if (opts.reducedMotion) {
    // a still frame, re-rendered on scroll only
    running = false;
  }

  const onVisibility = () => {
    if (opts.reducedMotion) return;
    if (document.hidden) {
      running = false;
      cancelAnimationFrame(raf);
    } else if (!running) {
      running = true;
      clock.getDelta();
      raf = requestAnimationFrame(render);
    }
  };
  document.addEventListener("visibilitychange", onVisibility);

  return {
    setProgress(p: number) {
      progress = Math.min(1, Math.max(0, p));
      if (opts.reducedMotion) {
        eased = progress;
        render();
      }
    },
    dispose() {
      running = false;
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", onVisibility);
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        (Array.isArray(mat) ? mat : mat ? [mat] : []).forEach((x) => {
          (x as THREE.MeshBasicMaterial).map?.dispose();
          x.dispose();
        });
      });
      renderer.dispose();
    },
  };
}
