import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { animate, stagger, utils, type AnimationParams } from "animejs";
import { ArrowDown, ArrowRight, Captions, Check, FileCode2, Film, Layers, Menu, MessageSquareText, Mic, Play, Sparkles, Wand2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { hasSession, ROUTES } from "@/lib/auth";
import { createScene } from "./scene";
import { CHAPTER_COUNT, StudioDemo } from "./studio-demo";

gsap.registerPlugin(ScrollTrigger);

const CHAPTERS = [
  {
    icon: MessageSquareText,
    kicker: "Describe",
    title: "It starts with one sentence.",
    body: "Type what the video is about, or drop in a deck, a PDF or a few screenshots. No timeline, no keyframes, no blank canvas.",
    points: ["Write a prompt or upload slides", "Attach your own images and clips", "Pick a mood, an audience and a length"],
  },
  {
    icon: Layers,
    kicker: "Plan",
    title: "Approve the story before any design.",
    body: "The Director drafts an outline first: one beat per slide, a theme and a mood. Reorder it, rewrite it, or approve it as it is.",
    points: ["Read the outline in the chat", "Ask for changes in plain words", "Approve to start designing"],
  },
  {
    icon: Film,
    kicker: "Design",
    title: "One slide at a time, in real motion.",
    body: "Each slide is built from real animation components (Remotion, anime.js, GSAP and Motion), then plays in the studio for your review.",
    points: ["Kinetic titles, charts and cards", "Watch it play the moment it is ready", "Approve, or ask for a redesign"],
  },
  {
    icon: Wand2,
    kicker: "Direct",
    title: "Talk to the Director like an editor.",
    body: "“Warmer.” “Faster.” “Use a chart for the numbers.” The Director picks the right tools, redesigns the slide and remembers your taste.",
    points: ["See every step it takes", "It learns what you approve", "Stop it anytime"],
  },
  {
    icon: Mic,
    kicker: "Voice",
    title: "Give it a voice and captions.",
    body: "Turn on the voiceover and the Director writes a script for every slide, records it and lights up the captions word by word.",
    points: ["Natural voices, on your machine", "Captions synced to every word", "Edit the script, re-record a slide"],
  },
  {
    icon: FileCode2,
    kicker: "Ship",
    title: "One file that plays anywhere.",
    body: "Export the finished video as a single standalone HTML file, as a video player or a scrolling web page. No plugins, no hosting.",
    points: ["Works offline", "Video player or web page", "Share it like any file"],
  },
] as const;

const ENGINES = [
  { name: "Remotion", note: "React scenes", hue: "from-sky-500/30" },
  { name: "anime.js", note: "Timelines & text", hue: "from-rose-500/30" },
  { name: "GSAP", note: "Scroll & motion", hue: "from-lime-500/30" },
  { name: "Motion", note: "Springs & layout", hue: "from-amber-500/30" },
  { name: "remocn", note: "Cinematic cards", hue: "from-violet-500/30" },
  { name: "Charts", note: "Numbers that grow", hue: "from-cyan-500/30" },
  { name: "Captions", note: "Word by word", hue: "from-fuchsia-500/30" },
  { name: "Themes", note: "One-click looks", hue: "from-orange-500/30" },
];

const STATS = [
  { n: 1, label: "sentence to start" },
  { n: 1, label: "slide at a time" },
  { n: 4, label: "animation engines" },
  { n: 1, label: "HTML file out" },
];

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function LandingPage() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [chapter, setChapter] = useState(0);
  const [scale, setScale] = useState(1);
  const inStory = useRef(false);
  // same as inStory, for rendering (the step dots and the active card)
  const [storyActive, setStoryActive] = useState(false);

  // three.js world, driven by the scroll
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const s = createScene(canvas, { reducedMotion: reducedMotion() });
    const st = ScrollTrigger.create({ start: 0, end: "max", onUpdate: (self) => s.setProgress(self.progress) });
    return () => {
      st.kill();
      s.dispose();
    };
  }, []);

  // the studio demo is laid out at 1100×660 and scaled to the screen
  useEffect(() => {
    const fit = () => setScale(Math.min(window.innerWidth < 1024 ? (window.innerWidth * 0.94) / 1100 : (window.innerWidth * 0.52) / 1100, (window.innerHeight * 0.78) / 660));
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);

  // in the hero the demo plays the whole story on its own; inside the story the scroll picks the chapter
  useEffect(() => {
    const t = setInterval(() => {
      if (!inStory.current) setChapter((c) => (c + 1) % CHAPTER_COUNT);
    }, 4200);
    return () => clearInterval(t);
  }, []);

  // hero entrance (anime.js): the headline assembles letter by letter in 3D
  useEffect(() => {
    if (reducedMotion()) {
      document.querySelectorAll<HTMLElement>(".lp-hero [data-hero]").forEach((n) => (n.style.opacity = "1"));
      return;
    }
    const a = animate(".lp-hero [data-letter]", { opacity: [0, 1], translateY: ["0.8em", 0], rotateX: [-90, 0], translateZ: [-80, 0], delay: stagger(26, { start: 200 }), duration: 1100, ease: "outExpo" });
    const b = animate(".lp-hero [data-hero]", { opacity: [0, 1], translateY: [24, 0], delay: stagger(120, { start: 900 }), duration: 900, ease: "outExpo" });
    const c = animate(".lp-scroll-cue", { translateY: [0, 8], loop: true, alternate: true, duration: 900, ease: "inOutSine" });
    return () => {
      a.revert();
      b.revert();
      c.revert();
    };
  }, []);

  // scroll choreography (GSAP + ScrollTrigger)
  useLayoutEffect(() => {
    const reduced = reducedMotion();
    const ctx = gsap.context(() => {
      const stage = stageRef.current!;
      const mm = gsap.matchMedia();

      mm.add({ desktop: "(min-width: 1024px)", mobile: "(max-width: 1023px)" }, (c) => {
        const desktop = c.conditions?.desktop;
        // hero: the studio floats behind the headline, tilted in 3D
        gsap.set(stage, desktop ? { xPercent: 18, yPercent: 4, rotateY: -24, rotateX: 14, rotateZ: 2, z: -120, opacity: 0.55, filter: "blur(0px) saturate(1)" } : { xPercent: 0, yPercent: 18, rotateY: 0, rotateX: 22, z: -200, opacity: 0.28 });
        if (reduced) return;
        gsap.to(stage, { rotateY: desktop ? -18 : 6, rotateX: desktop ? 10 : 16, duration: 6, ease: "sine.inOut", yoyo: true, repeat: -1 });

        // hero → story: it swings round and comes forward, next to the chapter text
        gsap
          .timeline({ scrollTrigger: { trigger: "#story", start: "top bottom", end: "top top", scrub: 1.2 } })
          .to(stage, desktop ? { xPercent: 34, yPercent: 0, rotateY: -10, rotateX: 4, rotateZ: 0, z: 0, opacity: 1 } : { yPercent: -68, rotateX: 10, z: -40, opacity: 1 }, 0)
          .to(".lp-hero-copy", { yPercent: -30, opacity: 0, rotateX: 18, ease: "power1.in" }, 0);

        // through the story: a slow 3D sway
        gsap.to(stage, { rotateY: desktop ? 6 : -4, scrollTrigger: { trigger: "#story", start: "top top", end: "bottom bottom", scrub: 1.5 } });

        // story → features: it sinks back into the world
        gsap.to(stage, {
          z: -900,
          rotateX: 38,
          yPercent: -12,
          opacity: 0,
          filter: "blur(6px) saturate(0.6)",
          scrollTrigger: { trigger: "#engines", start: "top 70%", end: "top 10%", scrub: 1 },
        });
      });

      const story = (on: boolean) => {
        inStory.current = on;
        setStoryActive(on);
      };
      // chapters follow the scroll
      gsap.utils.toArray<HTMLElement>(".lp-step").forEach((el, i) => {
        ScrollTrigger.create({
          trigger: el,
          start: "top 55%",
          end: "bottom 55%",
          onToggle: (self) => {
            if (self.isActive) {
              inStory.current = true;
              setStoryActive(true);
              setChapter(i);
            }
          },
        });
      });
      ScrollTrigger.create({ trigger: "#story", start: "top 60%", end: "bottom 40%", onLeaveBack: () => story(false), onEnter: () => story(true), onEnterBack: () => story(true), onLeave: () => story(false) });

      // progress rail of the story
      gsap.fromTo(".lp-rail-fill", { scaleY: 0 }, { scaleY: 1, ease: "none", scrollTrigger: { trigger: "#story", start: "top center", end: "bottom center", scrub: true } });

      if (reduced) return;

      // every chapter's copy rises in 3D
      gsap.utils.toArray<HTMLElement>(".lp-step-card").forEach((el) => {
        gsap.from(el, { opacity: 0, y: 80, rotateX: -35, transformOrigin: "50% 100%", duration: 1, ease: "power3.out", scrollTrigger: { trigger: el, start: "top 85%", toggleActions: "play none none reverse" } });
        gsap.from(el.querySelectorAll("li"), { opacity: 0, x: -24, stagger: 0.08, duration: 0.6, ease: "power2.out", scrollTrigger: { trigger: el, start: "top 70%", toggleActions: "play none none reverse" } });
      });

      // section titles
      gsap.utils.toArray<HTMLElement>("[data-reveal]").forEach((el) => {
        gsap.from(el, { opacity: 0, y: 60, rotateX: -40, transformOrigin: "50% 100%", duration: 1.1, ease: "expo.out", scrollTrigger: { trigger: el, start: "top 85%", toggleActions: "play none none reverse" } });
      });

      // the engines ring spins with the scroll
      gsap.fromTo(".lp-ring", { rotateY: 0 }, { rotateY: -270, ease: "none", scrollTrigger: { trigger: "#engines", start: "top bottom", end: "bottom top", scrub: 1 } });
      gsap.from(".lp-ring-wrap", { rotateX: 60, scale: 0.6, opacity: 0, ease: "power2.out", scrollTrigger: { trigger: "#engines", start: "top 90%", end: "top 30%", scrub: 1 } });

      // final call: the panel unfolds
      gsap.from(".lp-cta-card", { rotateX: 50, y: 120, scale: 0.85, opacity: 0, transformOrigin: "50% 100%", ease: "power3.out", scrollTrigger: { trigger: "#start", start: "top 90%", end: "top 35%", scrub: 1 } });
    });
    return () => ctx.revert();
  }, []);

  // stats count up when they come into view (anime.js)
  useEffect(() => {
    const els = Array.from(document.querySelectorAll<HTMLElement>("[data-stat-n]"));
    const reduced = reducedMotion();
    const st = ScrollTrigger.create({
      trigger: "#stats",
      start: "top 80%",
      once: true,
      onEnter: () => {
        if (reduced) return;
        els.forEach((el, i) => {
          const o = { v: 0 };
          animate(o, { v: Number(el.dataset.statN), duration: 1400, delay: i * 120, ease: "outExpo", modifier: utils.round(0), onUpdate: () => (el.textContent = String(o.v)) });
        });
        animate("#stats [data-stat-card]", { opacity: [0, 1], translateY: [40, 0], rotateY: [-30, 0], delay: stagger(120), duration: 1000, ease: "outExpo" });
      },
    });
    return () => st.kill();
  }, []);

  // cards tilt toward the pointer
  useEffect(() => {
    if (reducedMotion()) return;
    const cards = Array.from(document.querySelectorAll<HTMLElement>("[data-tilt]"));
    const handlers = cards.map((card) => {
      const move = (e: PointerEvent) => {
        const r = card.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width - 0.5;
        const y = (e.clientY - r.top) / r.height - 0.5;
        gsap.to(card, { rotateY: x * 14, rotateX: -y * 14, transformPerspective: 900, duration: 0.5, ease: "power2.out" });
      };
      const leave = () => gsap.to(card, { rotateY: 0, rotateX: 0, duration: 0.8, ease: "elastic.out(1, 0.5)" });
      card.addEventListener("pointermove", move);
      card.addEventListener("pointerleave", leave);
      return () => {
        card.removeEventListener("pointermove", move);
        card.removeEventListener("pointerleave", leave);
      };
    });
    return () => handlers.forEach((h) => h());
  }, []);

  const scrollTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth" });

  return (
    <div className="lp relative min-h-screen overflow-x-clip text-foreground">
      {/* layer 0: the 3D world */}
      <canvas ref={canvasRef} className="pointer-events-none fixed inset-0 z-0 size-full" aria-hidden />
      <div className="lp-vignette pointer-events-none fixed inset-0 z-0" aria-hidden />

      {/* layer 1: the studio demo, playing in the background */}
      <div className="pointer-events-none fixed inset-0 z-[1] flex items-center justify-center [perspective:1600px]" aria-hidden>
        <div ref={stageRef} className="lp-stage [transform-style:preserve-3d]" style={{ width: 1100 * scale, height: 660 * scale }}>
          <div style={{ transform: `scale(${scale})`, transformOrigin: "0 0" }}>
            <StudioDemo chapter={chapter} />
          </div>
          <div className="lp-reflection" />
        </div>
      </div>

      {/* layer 2: the story */}
      <div className="relative z-[2]">
        <LandingNav scrollTo={scrollTo} />

        {/* hero */}
        <section className="lp-hero relative flex min-h-[100svh] items-center px-5 pt-24 pb-16 sm:px-8">
          <div className="lp-hero-copy relative mx-auto w-full max-w-6xl [perspective:1200px]">
            <div className="lp-hero-shade pointer-events-none absolute -inset-x-24 -inset-y-16 -z-10" aria-hidden />
            <div className="max-w-3xl">
              <Badge data-hero variant="outline" className="mb-5 gap-1.5 border-primary/40 bg-primary/10 px-3 py-1 text-xs opacity-0 backdrop-blur">
                <Sparkles className="size-3.5 text-primary" /> An AI motion studio
              </Badge>
              <h1 className="text-[clamp(2.6rem,7vw,5.6rem)] leading-[0.95] font-bold tracking-tight [transform-style:preserve-3d]">
                <SplitWords text="Type an idea." />
                <br />
                <SplitWords text="Watch it move." gradient />
              </h1>
              <p data-hero className="mt-6 max-w-md text-base text-muted-foreground opacity-0 sm:text-lg">
                Prompt Motion turns one sentence into an animated video: an AI director plans it, designs it slide by slide and hands you a single file that plays anywhere.
              </p>
              <div data-hero className="mt-8 flex flex-wrap gap-3 opacity-0">
                <Button size="lg" className="h-12 px-6 text-base shadow-xl shadow-primary/30" onClick={() => scrollTo("story")}>
                  <Play className="fill-current" /> See the story
                </Button>
                <Button size="lg" variant="outline" className="h-12 border-white/15 bg-white/5 px-6 text-base backdrop-blur" onClick={() => scrollTo("engines")}>
                  What it&apos;s built with
                </Button>
              </div>
              <p data-hero className="mt-8 flex items-center gap-2 text-xs text-muted-foreground opacity-0">
                <span className="relative flex size-2">
                  <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" />
                  <span className="relative inline-flex size-2 rounded-full bg-emerald-400" />
                </span>
                The studio behind this page is playing a real session
              </p>
            </div>
          </div>
          <button onClick={() => scrollTo("story")} className="lp-scroll-cue absolute bottom-8 left-1/2 flex -translate-x-1/2 flex-col items-center gap-1 text-xs text-muted-foreground" aria-label="Scroll to the story">
            Scroll
            <ArrowDown className="size-4" />
          </button>
        </section>

        {/* the story: the studio stays on screen while each chapter scrolls past */}
        <section id="story" className="relative px-5 sm:px-8" aria-label="How Prompt Motion works">
          <div className="mx-auto grid max-w-6xl lg:grid-cols-[minmax(0,24rem)_1fr]">
            <div className="relative">
              {/* progress rail */}
              <div className="absolute top-0 bottom-0 left-[1.15rem] hidden w-px bg-white/10 sm:block" aria-hidden>
                <div className="lp-rail-fill h-full w-full origin-top bg-gradient-to-b from-primary via-cyan-400 to-primary" />
              </div>
              {CHAPTERS.map((c, i) => (
                <div key={c.kicker} className="lp-step flex min-h-[100svh] items-end pt-16 pb-10 lg:items-center lg:py-16">
                  <article className={cn("lp-step-card relative w-full rounded-2xl border border-white/10 bg-background/55 p-6 backdrop-blur-xl transition-[border-color,box-shadow] duration-500 sm:ml-12", chapter === i && storyActive && "border-primary/40 shadow-2xl shadow-primary/15")}>
                    <span className={cn("absolute top-7 -left-[2.45rem] hidden size-5 items-center justify-center rounded-full border-2 border-background text-[10px] font-semibold transition-colors sm:flex", chapter >= i && storyActive ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")}>{i + 1}</span>
                    <p className="flex items-center gap-2 text-xs font-semibold tracking-[0.18em] text-primary uppercase">
                      <c.icon className="size-4" /> Step {String(i + 1).padStart(2, "0")} · {c.kicker}
                    </p>
                    <h2 className="mt-3 text-3xl leading-tight font-bold tracking-tight sm:text-4xl">{c.title}</h2>
                    <p className="mt-3 text-muted-foreground">{c.body}</p>
                    <ul className="mt-5 space-y-2">
                      {c.points.map((p) => (
                        <li key={p} className="flex items-center gap-2.5 text-sm">
                          <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
                            <Check className="size-3" />
                          </span>
                          {p}
                        </li>
                      ))}
                    </ul>
                  </article>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* motion engines: a 3D ring */}
        <section id="engines" className="relative flex min-h-[120svh] flex-col items-center justify-center overflow-hidden px-5 py-24 sm:px-8">
          <div className="text-center [perspective:1000px]">
            <p data-reveal className="text-xs font-semibold tracking-[0.2em] text-primary uppercase">
              Built from real motion
            </p>
            <h2 data-reveal className="mx-auto mt-3 max-w-3xl text-4xl leading-tight font-bold tracking-tight sm:text-6xl">
              Every slide is made of <span className="lp-gradient-text">real animation components.</span>
            </h2>
            <p data-reveal className="mx-auto mt-4 max-w-xl text-muted-foreground">
              Not templates with your words pasted in. The Director composes each slide from the same engines motion designers use.
            </p>
          </div>
          <div className="lp-ring-wrap relative mt-16 h-[320px] w-full max-w-5xl [perspective:1400px] sm:h-[380px]">
            <div className="lp-ring absolute top-1/2 left-1/2 size-0 [transform-style:preserve-3d]">
              {ENGINES.map((e, i) => (
                <div
                  key={e.name}
                  className={cn("lp-engine absolute -top-[95px] -left-[105px] flex h-[190px] w-[210px] flex-col justify-between rounded-2xl border border-white/15 bg-gradient-to-br to-background/80 p-5 backdrop-blur-md", e.hue)}
                  style={{ transform: `rotateY(${i * (360 / ENGINES.length)}deg) translateZ(var(--lp-ring-r))` }}
                >
                  <EngineGlyph i={i} />
                  <div>
                    <p className="text-lg font-semibold">{e.name}</p>
                    <p className="text-sm text-muted-foreground">{e.note}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* stats */}
        <section id="stats" className="relative px-5 py-24 sm:px-8">
          <div className="mx-auto max-w-6xl">
            <h2 data-reveal className="max-w-2xl text-4xl leading-tight font-bold tracking-tight sm:text-5xl">
              Less tooling. <span className="text-muted-foreground">More story.</span>
            </h2>
            <div className="mt-12 grid gap-4 [perspective:1200px] sm:grid-cols-2 lg:grid-cols-4">
              {STATS.map((s) => (
                <div key={s.label} data-stat-card data-tilt className="rounded-2xl border border-white/10 bg-background/55 p-6 backdrop-blur-xl [transform-style:preserve-3d]">
                  <p className="lp-gradient-text text-6xl font-bold tabular-nums [transform:translateZ(40px)]" data-stat-n={s.n}>
                    {s.n}
                  </p>
                  <p className="mt-2 text-muted-foreground [transform:translateZ(20px)]">{s.label}</p>
                </div>
              ))}
            </div>
            <div className="mt-4 grid gap-4 [perspective:1200px] md:grid-cols-3">
              {[
                { icon: MessageSquareText, t: "A director, not a form", d: "Ask in plain words. It plans, designs, fixes and explains what it did." },
                { icon: Captions, t: "Voice and captions built in", d: "A script for every slide, recorded and captioned word by word." },
                { icon: FileCode2, t: "Yours to keep", d: "One standalone HTML file. No account needed to watch it." },
              ].map((f) => (
                <div key={f.t} data-tilt className="rounded-2xl border border-white/10 bg-background/55 p-6 backdrop-blur-xl [transform-style:preserve-3d]">
                  <span className="flex size-10 items-center justify-center rounded-xl bg-primary/15 text-primary [transform:translateZ(30px)]">
                    <f.icon className="size-5" />
                  </span>
                  <p className="mt-4 font-semibold [transform:translateZ(20px)]">{f.t}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{f.d}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* final call */}
        <section id="start" className="relative flex min-h-[100svh] items-center justify-center px-5 py-24 [perspective:1400px] sm:px-8">
          <div className="lp-cta-card relative w-full max-w-3xl overflow-hidden rounded-3xl border border-white/15 bg-background/50 p-8 text-center backdrop-blur-2xl sm:p-14">
            <div className="lp-cta-glow pointer-events-none absolute inset-0" aria-hidden />
            <p className="relative text-xs font-semibold tracking-[0.2em] text-primary uppercase">Your turn</p>
            <h2 className="relative mt-4 text-4xl leading-tight font-bold tracking-tight sm:text-6xl">
              You&apos;ve seen the story. <span className="lp-gradient-text">Now make yours.</span>
            </h2>
            <p className="relative mx-auto mt-4 max-w-md text-muted-foreground">One sentence is enough. The first slide is ready before your coffee is.</p>
            <div className="relative mt-8 flex flex-wrap justify-center gap-3">
              <Button asChild size="lg" className="h-12 px-7 text-base shadow-xl shadow-primary/30">
                {/* the app sits behind sign-in: new visitors create an account first */}
                <a href={hasSession() ? ROUTES.app : ROUTES.signup}>
                  <Sparkles /> Start creating
                </a>
              </Button>
              <Button size="lg" variant="outline" className="h-12 border-white/15 bg-white/5 px-7 text-base" onClick={() => window.scrollTo({ top: 0, behavior: reducedMotion() ? "auto" : "smooth" })}>
                Replay the story
              </Button>
            </div>
          </div>
        </section>

        <footer className="relative border-t border-white/10 bg-background/60 px-5 py-8 backdrop-blur sm:px-8">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 text-sm text-muted-foreground">
            <span className="flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground">
              <Film className="size-3.5" />
            </span>
            <span className="font-medium text-foreground">Prompt Motion</span>
            <span>· Type an idea. Watch it move.</span>
            <span className="ml-auto">Remotion · anime.js · GSAP · Motion · three.js</span>
          </div>
        </footer>
      </div>
    </div>
  );
}

/** Letters wrapped for the 3D entrance, words kept together so lines break between words only. */
const NAV_LINKS = [
  ["story", "How it works"],
  ["engines", "Motion engines"],
  ["stats", "Why"],
] as const;

/**
 * Floating navbar: compact once the page scrolls, highlights the section in view with a sliding pill, shows reading
 * progress along its bottom edge, and folds its links into a menu on small screens.
 */
function LandingNav({ scrollTo }: { scrollTo: (id: string) => void }) {
  const [scrolled, setScrolled] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [pill, setPill] = useState<{ left: number; width: number } | null>(null);
  const progressRef = useRef<HTMLDivElement>(null);
  const linksRef = useRef<HTMLDivElement>(null);
  // signed in on this browser: one "Open app" button instead of Sign in / Get started
  const [signedIn] = useState(hasSession);

  // one rAF-throttled scroll listener: compact state, section in view and progress
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const y = window.scrollY;
      setScrolled(y > 24);
      const max = document.documentElement.scrollHeight - window.innerHeight;
      if (progressRef.current) progressRef.current.style.transform = `scaleX(${max > 0 ? Math.min(1, y / max) : 0})`;
      const line = window.innerHeight * 0.4;
      let current: string | null = null;
      for (const [id] of NAV_LINKS) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= line && el.getBoundingClientRect().bottom > line) current = id;
      }
      setActive(current);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);

  // the sliding pill follows the active link
  useLayoutEffect(() => {
    const btn = active ? linksRef.current?.querySelector<HTMLElement>(`[data-nav="${active}"]`) : null;
    setPill(btn ? { left: btn.offsetLeft, width: btn.offsetWidth } : null);
  }, [active, scrolled]);

  // the mobile menu closes on Escape and when the screen widens
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const mq = window.matchMedia("(min-width: 768px)");
    const onMq = () => mq.matches && setOpen(false);
    window.addEventListener("keydown", onKey);
    mq.addEventListener("change", onMq);
    return () => {
      window.removeEventListener("keydown", onKey);
      mq.removeEventListener("change", onMq);
    };
  }, [open]);

  const go = (id: string) => {
    setOpen(false);
    scrollTo(id);
  };
  const ring = "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

  return (
    <header className="fixed inset-x-0 top-0 z-50 px-3">
      <nav
        aria-label="Landing"
        className={cn(
          "relative mx-auto mt-3 overflow-hidden rounded-2xl border backdrop-blur-xl transition-[max-width,background-color,border-color,box-shadow,padding] duration-300 ease-out motion-reduce:transition-none",
          scrolled ? "max-w-3xl border-white/12 bg-background/75 shadow-2xl shadow-black/40" : "max-w-6xl border-white/8 bg-background/30",
        )}
      >
        <div className={cn("flex items-center gap-2 px-3 transition-[padding] duration-300 motion-reduce:transition-none", scrolled ? "py-1.5" : "py-2.5")}>
          <button
            onClick={() => window.scrollTo({ top: 0, behavior: reducedMotion() ? "auto" : "smooth" })}
            className={cn("flex shrink-0 items-center gap-2 rounded-lg pr-1", ring)}
            aria-label="Prompt Motion — back to top"
          >
            <span className={cn("flex items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-lg shadow-primary/40 transition-all duration-300", scrolled ? "size-7" : "size-8")}>
              <Film className="size-4" />
            </span>
            <span className="font-semibold tracking-tight">Prompt Motion</span>
          </button>

          <div ref={linksRef} className="relative mx-auto hidden items-center text-sm md:flex">
            <span
              aria-hidden
              className={cn("absolute inset-y-0 rounded-lg bg-white/10 transition-all duration-300 ease-out motion-reduce:transition-none", pill ? "opacity-100" : "opacity-0")}
              style={pill ? { left: pill.left, width: pill.width } : undefined}
            />
            {NAV_LINKS.map(([id, label]) => (
              <button
                key={id}
                data-nav={id}
                onClick={() => go(id)}
                aria-current={active === id ? "true" : undefined}
                className={cn("relative rounded-lg px-3 py-1.5 transition-colors", ring, active === id ? "text-foreground" : "text-muted-foreground hover:text-foreground")}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-1 md:ml-0">
            {!signedIn && (
              <Button asChild variant="ghost" size="sm" className={cn("hidden text-muted-foreground hover:bg-white/5 hover:text-foreground sm:inline-flex", scrolled && "h-8")}>
                <a href={ROUTES.login}>Sign in</a>
              </Button>
            )}
            <Button asChild size="sm" className={cn("shadow-lg shadow-primary/30", scrolled && "h-8")}>
              <a href={signedIn ? ROUTES.app : ROUTES.signup}>
                {signedIn ? "Open app" : "Get started"} <ArrowRight />
              </a>
            </Button>
          </div>
          <button
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            aria-controls="lp-mobile-menu"
            aria-label={open ? "Close menu" : "Open menu"}
            className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-white/5 hover:text-foreground md:hidden", ring)}
          >
            {open ? <X className="size-4" /> : <Menu className="size-4" />}
          </button>
        </div>

        {/* mobile links */}
        <div id="lp-mobile-menu" hidden={!open} className="border-t border-white/10 p-2 md:hidden">
          {NAV_LINKS.map(([id, label]) => (
            <button
              key={id}
              onClick={() => go(id)}
              aria-current={active === id ? "true" : undefined}
              className={cn("flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-sm transition-colors", ring, active === id ? "bg-white/10 text-foreground" : "text-muted-foreground hover:bg-white/5 hover:text-foreground")}
            >
              {label}
              <ArrowRight className="size-3.5 opacity-50" />
            </button>
          ))}
          {!signedIn && (
            <a
              href={ROUTES.login}
              className={cn("mt-1 flex w-full items-center justify-between rounded-lg border-t border-white/10 px-3 py-2.5 text-sm text-muted-foreground transition-colors hover:bg-white/5 hover:text-foreground sm:hidden", ring)}
            >
              Sign in
              <ArrowRight className="size-3.5 opacity-50" />
            </a>
          )}
        </div>

        {/* reading progress */}
        <div aria-hidden className="absolute inset-x-0 bottom-0 h-px bg-white/5">
          <div ref={progressRef} className="h-full origin-left bg-gradient-to-r from-primary via-violet-400 to-cyan-400" style={{ transform: "scaleX(0)" }} />
        </div>
      </nav>
    </header>
  );
}

function SplitWords({ text, gradient = false }: { text: string; gradient?: boolean }) {
  // a gradient can't be clipped through letters that animate in 3D, so each letter carries its slice of it
  const total = text.length;
  let at = 0;
  return (
    <span aria-label={text} role="text">
      {text.split(" ").map((w, wi) => (
        <span key={wi} className="inline-block whitespace-nowrap" aria-hidden>
          {w.split("").map((ch, i) => {
            const pos = at++;
            return (
              <span
                key={i}
                data-letter
                className={cn("inline-block opacity-0 [backface-visibility:hidden]", gradient && "lp-gradient-text")}
                style={gradient ? { backgroundSize: `${total * 100}% 100%`, backgroundPosition: `${(pos / Math.max(1, total - 1)) * 100}% 0` } : undefined}
              >
                {ch}
              </span>
            );
          })}
          {wi < text.split(" ").length - 1 && <span className="inline-block">{(at++, "\u00a0")}</span>}
        </span>
      ))}
    </span>
  );
}

/** A tiny looping animation on each engine card (anime.js). */
function EngineGlyph({ i }: { i: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || reducedMotion()) return;
    const dots = el.querySelectorAll("span");
    const variants: AnimationParams[] = [
      { translateY: [0, -14], delay: stagger(90), loop: true, alternate: true, duration: 600, ease: "inOutSine" },
      { scale: [0.4, 1], opacity: [0.3, 1], delay: stagger(120), loop: true, alternate: true, duration: 700, ease: "inOutQuad" },
      { rotate: [0, 180], delay: stagger(100), loop: true, alternate: true, duration: 900, ease: "inOutBack" },
      { translateX: [0, 12], delay: stagger(80, { from: "center" }), loop: true, alternate: true, duration: 650, ease: "inOutSine" },
    ];
    const a = animate(dots, variants[i % variants.length]);
    return () => {
      a.revert();
    };
  }, [i]);
  return (
    <div ref={ref} className="flex h-8 items-end gap-1.5" aria-hidden>
      {Array.from({ length: 5 }, (_, k) => (
        <span key={k} className={cn("block size-3 rounded-[4px]", k % 2 ? "bg-cyan-300/90" : "bg-primary")} />
      ))}
    </div>
  );
}
