import type { Project } from "@backend/lib/types";

/** A minimal project for pure-function tests (only the fields the harness reads). */
export function project(over: Partial<Project> & { slideCount?: number; designed?: number; inReview?: number } = {}): Project {
  const { slideCount = 4, designed = 0, inReview, ...rest } = over;
  const slides = Array.from({ length: slideCount }, (_, i) => ({
    index: i,
    status: i === inReview ? "review" : i < designed ? "approved" : "pending",
    brief: { title: `Slide title ${i + 1}`, layout: "title-bullets" },
    spec: i < designed || i === inReview ? { title: `Slide title ${i + 1}`, layout: "title-bullets", animations: {}, duration: 6 } : null,
  }));
  return { id: "p1", title: "Test video", mode: "prompt", prompt: "A video about coffee", stage: "designing", currentIndex: 0, theme: "midnight", mood: "calm", media: [], options: {}, voiceover: { on: false }, slides, ...rest } as unknown as Project;
}
