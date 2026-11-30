import { useEffect, useRef } from "react";
import { animate, createTimeline, stagger, utils } from "animejs";
import { Check, Download, FileCode2, Film, Library, Mic, Palette, RefreshCw, SendHorizontal, SlidersHorizontal, Sparkles, Wand2 } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A self-playing replica of the video studio (a mock, not wired to anything). `chapter` picks which moment of the
 * story it plays: 0 prompt · 1 outline · 2 design · 3 director · 4 voice · 5 export. Every change replays that
 * moment with anime.js.
 */

export const CHAPTER_COUNT = 6;
const PROMPT = "A 30-second launch video for our coffee-ordering app";
const OUTLINE = ["Hook · Coffee, on autopilot", "Problem · Queues eat your morning", "Product · Order in one tap", "Proof · 3h saved every week", "Call to action · Try it free"];
const CAPTION = ["Your", "team", "gets", "three", "hours", "back", "every", "week."];

export function StudioDemo({ chapter, className }: { chapter: number; className?: string }) {
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const q = (s: string) => Array.from(el.querySelectorAll<HTMLElement>(s));
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const anims: { revert?: () => void; pause?: () => void }[] = [];
    const add = <T extends { revert?: () => void; pause?: () => void }>(a: T) => (anims.push(a), a);

    // every chapter enters with its own pieces
    const enter = q(`[data-ch="${chapter}"] [data-in]`);
    if (reduced) {
      enter.forEach((n) => (n.style.opacity = "1"));
    } else {
      add(animate(enter, { opacity: [0, 1], translateY: [14, 0], scale: [0.97, 1], delay: stagger(110, { start: 120 }), duration: 520, ease: "outExpo" }));
    }

    if (chapter === 0) {
      // the prompt types itself into the chat box
      const field = el.querySelector<HTMLElement>("[data-type]");
      if (field) {
        const o = { n: 0 };
        field.textContent = reduced ? PROMPT : "";
        if (!reduced)
          add(
            animate(o, {
              n: PROMPT.length,
              duration: 2400,
              delay: 400,
              ease: "linear",
              modifier: utils.round(0),
              onUpdate: () => (field.textContent = PROMPT.slice(0, o.n)),
            }),
          );
      }
      if (!reduced) add(animate(q("[data-send]"), { scale: [1, 1.18, 1], delay: 2900, duration: 600, loop: true, loopDelay: 900, ease: "inOutSine" }));
    }

    if (chapter === 1 && !reduced) {
      add(animate(q("[data-board]"), { opacity: [0, 1], rotateY: [-35, 0], translateZ: [-120, 0], delay: stagger(140, { start: 500 }), duration: 900, ease: "outExpo" }));
      add(animate(q("[data-approve]"), { boxShadow: ["0 0 0 0 rgba(167,139,250,0.6)", "0 0 0 10px rgba(167,139,250,0)"], loop: true, duration: 1400, delay: 1600 }));
    }

    if (chapter === 2 || chapter === 3 || chapter === 4) {
      if (!reduced) {
        const tl = add(createTimeline({ defaults: { ease: "outExpo" } }));
        tl.add(q(`[data-ch="${chapter}"] [data-kicker]`), { opacity: [0, 1], translateX: [-20, 0], duration: 600 }, 150)
          .add(q(`[data-ch="${chapter}"] [data-char]`), { opacity: [0, 1], translateY: ["0.6em", 0], rotateX: [-80, 0], delay: stagger(28), duration: 700 }, 250)
          .add(q(`[data-ch="${chapter}"] [data-stat]`), { opacity: [0, 1], translateY: [24, 0], scale: [0.9, 1], delay: stagger(120), duration: 700 }, 700)
          .add(q(`[data-ch="${chapter}"] [data-bar]`), { scaleY: [0, 1], delay: stagger(60), duration: 800 }, 900);
        // the numbers count up
        q(`[data-ch="${chapter}"] [data-count]`).forEach((n) => {
          const to = Number(n.dataset.count);
          const o = { v: 0 };
          add(animate(o, { v: to, duration: 1400, delay: 800, ease: "outExpo", modifier: utils.round(0), onUpdate: () => (n.textContent = `${o.v}${n.dataset.suffix ?? ""}`) }));
        });
        // the playhead runs
        add(animate(q(`[data-ch="${chapter}"] [data-playhead]`), { width: ["0%", "100%"], duration: 6000, loop: true, ease: "linear" }));
      }
    }

    if (chapter === 3 && !reduced) {
      add(animate(q("[data-step]"), { opacity: [0, 1], translateX: [-10, 0], delay: stagger(450, { start: 900 }), duration: 500, ease: "outQuad" }));
      add(animate(q("[data-theme-sweep]"), { opacity: [0, 0.85, 0], translateX: ["-100%", "100%"], duration: 1600, delay: 1900, ease: "inOutQuad" }));
    }

    if (chapter === 4 && !reduced) {
      add(animate(q("[data-wave]"), { scaleY: [0.25, 1, 0.4], duration: 700, delay: stagger(45, { from: "center" }), loop: true, alternate: true, ease: "inOutSine" }));
      const words = q("[data-word]");
      add(
        animate(words, {
          color: ["rgba(255,255,255,0.45)", "#ffffff"],
          scale: [1, 1.08, 1],
          delay: stagger(330, { start: 600 }),
          duration: 330,
          loop: true,
          loopDelay: 1200,
          ease: "outQuad",
        }),
      );
    }

    if (chapter === 5 && !reduced) {
      add(animate(q("[data-export]"), { opacity: [0, 1], translateY: [40, 0], rotateX: [25, 0], scale: [0.9, 1], duration: 900, delay: 300, ease: "outExpo" }));
      add(animate(q("[data-file]"), { translateZ: [0, 60], rotateY: [0, -14], duration: 1600, delay: 1300, loop: true, alternate: true, ease: "inOutSine" }));
      add(animate(q("[data-check]"), { opacity: [0, 1], scale: [0.4, 1], delay: stagger(220, { start: 900 }), duration: 500, ease: "outBack" }));
    }

    return () => anims.forEach((a) => (a.revert ? a.revert() : a.pause?.()));
  }, [chapter]);

  const done = (i: number) => (chapter >= 5 ? "approved" : chapter >= 3 && i === 0 ? "approved" : chapter >= 2 && i === 0 ? "review" : "pending");

  return (
    <div ref={root} className={cn("lp-demo relative flex h-[660px] w-[1100px] flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#0b0a14] text-[13px] text-white shadow-2xl", className)} aria-hidden>
      {/* header */}
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-white/10 px-4">
        <span className="flex size-6 items-center justify-center rounded-md bg-violet-500/90">
          <Film className="size-3.5" />
        </span>
        <span className="font-semibold">Prompt Motion</span>
        <span className="text-white/30">/</span>
        <span className="text-white/70">{chapter === 0 ? "New video" : "Coffee app launch"}</span>
        <span className="ml-auto flex items-center gap-2 rounded-full border border-white/10 px-3 py-1 text-[11px] text-white/60">
          <span className={cn("size-1.5 rounded-full", chapter === 0 || chapter === 5 ? "bg-emerald-400" : "lp-pulse bg-violet-400")} />
          {["AI ready", "Planning", "Designing", "Redesigning", "Recording voiceover", "AI ready"][chapter]}
        </span>
        <span className="flex items-center gap-1 rounded-md bg-violet-500 px-2.5 py-1 text-[11px] font-medium">
          <Download className="size-3" /> Export
        </span>
      </div>

      <div className="flex min-h-0 flex-1">
        {/* tool rail */}
        <div className="flex w-14 shrink-0 flex-col items-center gap-4 border-r border-white/10 py-4 text-white/45">
          {[Library, SlidersHorizontal, Mic, Palette].map((I, i) => (
            <span key={i} className={cn("flex size-8 items-center justify-center rounded-lg", (chapter === 4 && i === 2) || (chapter === 3 && i === 3) ? "bg-violet-500/20 text-violet-300" : "")}>
              <I className="size-4" />
            </span>
          ))}
        </div>

        {/* player + filmstrip */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="lp-grid relative flex flex-1 items-center justify-center p-6">
            <div className="relative aspect-video w-full max-w-[620px] overflow-hidden rounded-xl border border-white/10 bg-black shadow-2xl shadow-violet-950/50 [perspective:900px]">
              {chapter === 0 && (
                <div data-ch="0" className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-white/40">
                  <div data-in className="lp-shimmer h-3 w-48 rounded-full opacity-0" />
                  <div data-in className="lp-shimmer h-3 w-32 rounded-full opacity-0" />
                  <p data-in className="mt-2 text-xs opacity-0">Your video appears here</p>
                </div>
              )}
              {chapter === 1 && (
                <div data-ch="1" className="absolute inset-0 grid grid-cols-5 items-center gap-2 p-5 [transform-style:preserve-3d]">
                  {OUTLINE.map((o, i) => (
                    <div key={o} data-board className="flex aspect-[3/4] flex-col justify-between rounded-lg border border-white/10 bg-white/[0.04] p-2 opacity-0">
                      <span className="text-[9px] text-violet-300">0{i + 1}</span>
                      <span className="text-[10px] leading-tight text-white/80">{o.split(" · ")[1]}</span>
                      <span className="h-1 w-2/3 rounded bg-white/15" />
                    </div>
                  ))}
                </div>
              )}
              {(chapter === 2 || chapter === 3 || chapter === 4) && <DesignedSlide chapter={chapter} />}
              {chapter === 5 && (
                <div data-ch="5" className="absolute inset-0 flex items-center justify-center bg-gradient-to-br from-[#1b1240] to-black [perspective:900px]">
                  <div data-export className="w-[78%] rounded-xl border border-white/15 bg-[#14121f]/95 p-4 opacity-0 shadow-2xl">
                    <p className="flex items-center gap-2 font-semibold">
                      <Download className="size-4 text-violet-300" /> Export your video
                    </p>
                    <div className="mt-3 flex items-center gap-3 [transform-style:preserve-3d]">
                      <div data-file className="flex size-16 shrink-0 flex-col items-center justify-center rounded-lg bg-gradient-to-br from-violet-500 to-cyan-500 shadow-lg shadow-violet-500/40">
                        <FileCode2 className="size-6" />
                        <span className="text-[9px] font-semibold">.html</span>
                      </div>
                      <div className="min-w-0 flex-1 space-y-1.5 text-[11px] text-white/75">
                        {["coffee-launch.html · one file", "Plays offline, no plugins", "Video player or web page"].map((t) => (
                          <p key={t} className="flex items-center gap-1.5">
                            <Check data-check className="size-3 text-emerald-400 opacity-0" /> {t}
                          </p>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
          <div className="flex h-24 shrink-0 items-center gap-3 border-t border-white/10 px-4">
            <div className="w-20 text-[11px]">
              <p className="font-semibold">Slides</p>
              <p className="text-white/45">{chapter >= 5 ? "5 of 5" : chapter >= 3 ? "1 of 5" : "0 of 5"} approved</p>
            </div>
            {OUTLINE.map((o, i) => {
              const s = chapter < 1 ? "empty" : done(i);
              return (
                <div key={o} className={cn("relative h-14 w-24 overflow-hidden rounded-md border", s === "review" ? "border-amber-400/70" : "border-white/10", s === "empty" && "border-dashed opacity-40")}>
                  <div className={cn("absolute inset-0", (chapter >= 2 && i === 0) || chapter >= 5 ? "bg-gradient-to-br from-violet-700/70 to-[#0b0a14]" : "bg-white/[0.03]")} />
                  {s !== "empty" && <span className={cn("absolute top-1 left-1 size-1.5 rounded-full", s === "approved" ? "bg-emerald-400" : s === "review" ? "bg-amber-400" : "bg-white/30")} />}
                  <span className="absolute bottom-1 left-1.5 text-[9px] text-white/60">0{i + 1}</span>
                </div>
              );
            })}
          </div>
        </div>

        {/* chat */}
        <div className="flex w-[300px] shrink-0 flex-col border-l border-white/10 bg-white/[0.02]">
          <div className="flex h-10 items-center gap-2 border-b border-white/10 px-3 text-[12px] font-semibold">
            <Sparkles className="size-3.5 text-violet-300" /> AI director
          </div>
          <div data-ch={chapter} className="flex flex-1 flex-col justify-end gap-2.5 overflow-hidden p-3 text-[11.5px] leading-snug">
            {chapter === 0 && <Bot data-in>Hi! Describe a video, or drop in your slides. I&apos;ll design it one slide at a time.</Bot>}
            {chapter === 1 && (
              <>
                <Me data-in>{PROMPT}</Me>
                <Bot data-in>
                  <p className="font-semibold text-white">Outline · 5 slides</p>
                  <ol className="mt-1.5 space-y-1">
                    {OUTLINE.map((o, i) => (
                      <li key={o} className="flex gap-1.5 rounded border border-white/10 bg-black/20 px-1.5 py-1 text-[10.5px]">
                        <span className="text-white/40">0{i + 1}</span> {o}
                      </li>
                    ))}
                  </ol>
                  <span data-approve className="mt-2 inline-flex items-center gap-1 rounded-md bg-violet-500 px-2 py-1 text-[10.5px] font-medium text-white">
                    <Check className="size-3" /> Approve &amp; design slide 1
                  </span>
                </Bot>
              </>
            )}
            {chapter === 2 && (
              <Bot data-in className="border-violet-400/40">
                <p className="flex items-center gap-1 font-semibold text-white">
                  <Film className="size-3.5 text-violet-300" /> Slide 1 · hero
                </p>
                <p className="mt-1">A bold kinetic title, three stat cards and a growing chart. How does it look?</p>
                <div className="mt-2 flex gap-1.5">
                  <span className="inline-flex items-center gap-1 rounded-md bg-violet-500 px-2 py-1 text-[10.5px] text-white">
                    <Check className="size-3" /> Approve &amp; next
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-md border border-white/15 px-2 py-1 text-[10.5px]">
                    <RefreshCw className="size-3" /> Redesign
                  </span>
                </div>
              </Bot>
            )}
            {chapter === 3 && (
              <>
                <Me data-in>Make it warmer and more energetic</Me>
                <Bot data-in>
                  <div className="space-y-1">
                    {["redesign_slide", "set_theme · sunset", "validate"].map((s) => (
                      <p key={s} data-step className="flex items-center gap-1.5 font-mono text-[10px] text-white/70 opacity-0">
                        <Wand2 className="size-3 text-violet-300" /> {s} <Check className="ml-auto size-3 text-emerald-400" />
                      </p>
                    ))}
                  </div>
                  <p className="mt-1.5">Warmer palette, faster entrances. Better?</p>
                </Bot>
              </>
            )}
            {chapter === 4 && (
              <Bot data-in>
                <p className="flex items-center gap-1 font-semibold text-white">
                  <Mic className="size-3.5 text-violet-300" /> Voiceover recorded
                </p>
                <p className="mt-1">Wrote a script for every slide and recorded it with captions, word by word.</p>
              </Bot>
            )}
            {chapter === 5 && (
              <Bot data-in className="border-emerald-400/40">
                <p className="flex items-center gap-1 font-semibold text-white">
                  <Check className="size-3.5 text-emerald-400" /> Video ready
                </p>
                <p className="mt-1">All 5 slides approved. Play it, or export one standalone HTML file.</p>
              </Bot>
            )}
          </div>
          <div className="flex items-end gap-2 p-3">
            <div className="min-h-9 flex-1 rounded-lg border border-white/15 bg-black/30 px-2.5 py-2 text-[11.5px] text-white/85">
              {chapter === 0 ? (
                <>
                  <span data-type />
                  <span className="lp-caret" />
                </>
              ) : (
                <span className="text-white/35">Feedback for slide 1…</span>
              )}
            </div>
            <span data-send className="flex size-8 items-center justify-center rounded-lg bg-violet-500">
              <SendHorizontal className="size-3.5" />
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function DesignedSlide({ chapter }: { chapter: number }) {
  const warm = chapter >= 3;
  const title = "Coffee, on autopilot.";
  return (
    <div data-ch={chapter} className={cn("absolute inset-0 overflow-hidden p-6 transition-colors duration-700", warm ? "bg-gradient-to-br from-[#3a1430] via-[#1b0d1e] to-[#0d0610]" : "bg-gradient-to-br from-[#1d1546] via-[#0f0c24] to-[#07060f]")}>
      <div className={cn("absolute -top-16 -right-10 size-56 rounded-full blur-3xl", warm ? "bg-orange-500/40" : "bg-violet-500/40")} />
      {chapter === 3 && <div data-theme-sweep className="pointer-events-none absolute inset-0 bg-gradient-to-r from-transparent via-orange-300/40 to-transparent opacity-0" />}
      <p data-kicker className={cn("relative text-[10px] font-semibold tracking-[0.2em] opacity-0", warm ? "text-orange-300" : "text-violet-300")}>
        COFFEE APP · LAUNCH
      </p>
      <h3 className="relative mt-1.5 text-[34px] leading-[1.05] font-bold [perspective:600px]">
        {title.split("").map((c, i) => (
          <span key={i} data-char className={cn("inline-block opacity-0", i > 10 && (warm ? "lp-text-warm" : "lp-text-cool"))}>
            {c === " " ? " " : c}
          </span>
        ))}
      </h3>
      <div className="relative mt-4 flex gap-2.5">
        {[
          { n: 3, s: "h", l: "saved / week" },
          { n: 92, s: "%", l: "on time" },
          { n: 412, s: "", l: "orders today" },
        ].map((x) => (
          <div key={x.l} data-stat className="rounded-lg border border-white/10 bg-white/[0.06] px-3 py-2 opacity-0 backdrop-blur">
            <p className="text-[20px] font-bold tabular-nums" data-count={x.n} data-suffix={x.s}>
              {x.n}
              {x.s}
            </p>
            <p className="text-[9.5px] text-white/55">{x.l}</p>
          </div>
        ))}
      </div>
      <div className="absolute right-6 bottom-9 flex h-20 items-end gap-1.5">
        {[30, 48, 40, 62, 55, 78, 92].map((h, i) => (
          <span key={i} data-bar className={cn("w-3 origin-bottom rounded-t", warm ? (i % 2 ? "bg-amber-400/85" : "bg-orange-500/85") : i % 2 ? "bg-cyan-400/80" : "bg-violet-400/90")} style={{ height: `${h}%` }} />
        ))}
      </div>
      {chapter === 4 && (
        <div className="absolute inset-x-6 bottom-9 flex flex-col items-center gap-2">
          <div className="flex h-7 items-center gap-[3px]">
            {Array.from({ length: 28 }, (_, i) => (
              <span key={i} data-wave className="h-full w-[3px] rounded-full bg-violet-300/90" style={{ transform: `scaleY(${0.3 + ((i * 7) % 10) / 14})` }} />
            ))}
          </div>
          <p className="rounded-md bg-black/60 px-2.5 py-1 text-[12px] font-medium">
            {CAPTION.map((w, i) => (
              <span key={i} data-word className="mr-1 inline-block text-white/45">
                {w}
              </span>
            ))}
          </p>
        </div>
      )}
      {/* player chrome */}
      <div className="absolute inset-x-0 bottom-0 h-1 bg-white/10">
        <div data-playhead className={cn("h-full w-1/3", warm ? "bg-orange-400" : "bg-violet-400")} />
      </div>
    </div>
  );
}

function Bot({ children, className, ...rest }: { children: React.ReactNode; className?: string } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...rest} className={cn("flex gap-1.5 opacity-0", className && "")}>
      <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-violet-500/20 text-violet-300">
        <Sparkles className="size-3" />
      </span>
      <div className={cn("min-w-0 flex-1 rounded-xl rounded-tl-sm border border-white/10 bg-white/[0.04] px-2.5 py-2 text-white/70", className)}>{children}</div>
    </div>
  );
}

function Me({ children, ...rest }: { children: React.ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...rest} className="ml-8 self-end rounded-xl rounded-br-sm bg-violet-500 px-2.5 py-2 text-white opacity-0">
      {children}
    </div>
  );
}
