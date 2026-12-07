import { sanitize } from "@agents/injection";
import type { Project } from "@backend/lib/types";
import type { MediaKind } from "@agents/generators/common";

/**
 * The rule-based shot prompt (no model call): used when the shot writer's model fails, and unit-tested directly.
 * Pure function — kept apart from shot-writer.ts so tests don't load the LLM client.
 */
const MOOD_LOOK: Record<string, string> = {
  energetic: "vivid colours, dynamic motion, bright light",
  calm: "soft natural light, gentle slow motion, muted palette",
  playful: "bright cheerful colours, bouncy playful motion",
  elegant: "refined composition, soft golden light, slow graceful motion",
  techy: "cool blue and violet light, clean futuristic look, smooth camera glide",
  bold: "high contrast, saturated colours, dramatic light",
};

/** The video's one visual style, from its mood: every scene uses the same look so the shots read as one film. */
export const moodLook = (mood: string) => MOOD_LOOK[mood] ?? "cinematic lighting";

/**
 * Continuity notes for the shot writer (Flow-style film): the video's single visual style, this scene's role in the
 * story (opening establishing shot · varied middle framing · closing image) and the last shots already made, so a new
 * shot continues them with the same look, palette, subject and setting.
 */
export function continuity(p: Project, index: number, kind: MediaKind): string[] {
  const total = p.slides.length;
  const role =
    index === 0
      ? "the opening shot: a wide establishing shot that sets the world of the video"
      : index === total - 1
        ? "the closing shot: a calm, memorable final image that resolves the story"
        : "a middle shot: change the framing from the previous shot (wide, medium or close-up) and keep the motion smooth";
  const earlier = p.slides
    .slice(0, index)
    .map((s) => s.brief.shot)
    .filter((sh): sh is NonNullable<typeof sh> => !!sh && sh.kind === kind && !!sh.prompt)
    .slice(-2)
    .map((sh) => sanitize(sh.prompt).slice(0, 320));
  return [
    `Visual style for EVERY scene of this video (keep it identical): ${moodLook(p.mood)}, cinematic, one consistent colour grade.`,
    `This scene is ${role}.`,
    ...earlier.map((e, i) => `${i === earlier.length - 1 ? "Previous shot" : "Shot before that"}: ${e}`),
    earlier.length ? "Continue those shots like one film: same look, colour palette, recurring subject and setting." : "",
  ].filter(Boolean);
}

export function ruleShot(p: Project, index: number, kind: MediaKind, opts: { description?: string; feedback?: string } = {}): string {
  const s = p.slides[index];
  const subject = sanitize(opts.description) || [s.spec?.title ?? s.brief.title, s.brief.goal].filter(Boolean).join(", ");
  const look = moodLook(p.mood);
  const motion = kind === "video" ? ", slow camera push in, smooth motion" : ", sharp detailed still";
  const fb = sanitize(opts.feedback);
  return `${subject}. ${look}${motion}, cinematic, high quality${fb ? `, ${fb}` : ""}. No text or letters.`.replace(/\s+/g, " ").trim().slice(0, 700);
}
