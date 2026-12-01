import { useEffect, type RefObject } from "react";
import { animate, stagger } from "animejs";

export const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Fade + rise the `[data-enter]` children of a container in, one after another. Runs again when `deps` change (a
 * section that appears later is brought in too); elements already shown are left alone.
 */
export function useEntrance(ref: RefObject<HTMLElement | null>, deps: unknown[] = []) {
  useEffect(() => {
    const items = [...(ref.current?.querySelectorAll<HTMLElement>("[data-enter]:not([data-entered])") ?? [])];
    if (!items.length) return;
    items.forEach((el) => el.setAttribute("data-entered", ""));
    if (reducedMotion()) {
      items.forEach((el) => (el.style.opacity = "1"));
      return;
    }
    // completes even if the effect re-runs: an element left half-faded would stay hidden
    animate(items, { opacity: [0, 1], y: [14, 0], filter: ["blur(4px)", "blur(0px)"], duration: 620, delay: stagger(70), ease: "outCubic" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/** Slow drifting glow behind the auth and home pages. */
export function useAmbientGlow(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const blobs = ref.current?.querySelectorAll<HTMLElement>("[data-glow]");
    if (!blobs?.length || reducedMotion()) return;
    const a = animate(blobs, {
      x: () => [0, (Math.random() - 0.5) * 120],
      y: () => [0, (Math.random() - 0.5) * 90],
      scale: [1, 1.12],
      duration: 9000,
      delay: stagger(1200),
      ease: "inOutSine",
      loop: true,
      alternate: true,
    });
    return () => void a.revert();
  }, [ref]);
}

/** The glow layer itself (pair with useAmbientGlow on a parent). */
export function AmbientGlow() {
  return (
    <div className="pointer-events-none absolute inset-0 -z-10 overflow-hidden" aria-hidden>
      <div data-glow className="absolute top-[-12%] left-[8%] size-[440px] rounded-full bg-primary/20 blur-[110px]" />
      <div data-glow className="absolute right-[6%] bottom-[-14%] size-[400px] rounded-full bg-cyan-500/12 blur-[110px]" />
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_1px_1px,var(--color-border)_1px,transparent_0)] [background-size:28px_28px] opacity-40 [mask-image:radial-gradient(ellipse_at_center,black_30%,transparent_75%)]" />
    </div>
  );
}
