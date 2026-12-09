import { checkTake } from "@agents/flow/critic";
import type { MediaKind, MediaResult } from "@agents/generators/common";
import { assertVisionReady, mediaModeration, visionVerdicts, type VisionCheckId } from "./vision";

/**
 * Critic agent (reusable subagent): reviews a generated take and says whether it can be used. Workflows choose which
 * checks run — usually through a profile — and each check is registered by id, so new ones plug in with
 * registerCheck() without changing any caller.
 *
 * Built in:
 *   "file"            the technical check (agents/flow/critic.ts): really an image / video of the requested kind, not
 *                     empty or truncated, a clip has a length. No model.
 *   "safe"            content safety of the PICTURE (vision model). Fails closed in production (MEDIA_MODERATION).
 *   "no-text"         no garbled text, captions, logos or watermarks (vision model; skipped without one)
 *   "single-subject"  exactly one clear main character (vision; portraits)
 *   "likeness"        the main character matches the reference image (vision; needs `reference`)
 * All the vision checks a take needs are answered by ONE vision call.
 *
 * Profiles: "technical" (file) · "scene" (file, safe, no-text) · "portrait" / "ingredient" (file, safe, no-text,
 * single-subject) · "edit" (file, safe).
 */

export type Verdict = { ok: true } | { ok: false; reason: string };

export interface CriticInput {
  kind: MediaKind;
  take: MediaResult;
  /** the prompt the take was made from (for checks that compare the result with what was asked) */
  prompt?: string;
  /** reference picture of the character (likeness) */
  reference?: { data: Buffer; mime: string };
}

export interface CriticCheck {
  id: string;
  /** which media the check applies to (default: both) */
  kinds?: MediaKind[];
  /** answered by the shared vision call instead of `run` */
  vision?: VisionCheckId;
  run?: (input: CriticInput) => Verdict | Promise<Verdict>;
}

export const DEFAULT_CHECKS = ["file"] as const;

export const CHECK_PROFILES = {
  technical: ["file"],
  scene: ["file", "safe", "no-text"],
  portrait: ["file", "safe", "no-text", "single-subject"],
  // a reusable reference picture of an object or place: one clear subject (AgentDesign/03 · Critic)
  ingredient: ["file", "safe", "no-text", "single-subject"],
  // an edited picture: the user's own image may contain text, so only the file and safety are checked
  edit: ["file", "safe"],
} as const satisfies Record<string, readonly string[]>;
export type CheckProfile = keyof typeof CHECK_PROFILES;

/** A profile's checks, plus "likeness" when the take must match a reference picture. */
export function checksFor(profile: CheckProfile, opts: { likeness?: boolean } = {}): string[] {
  return [...CHECK_PROFILES[profile], ...(opts.likeness ? ["likeness"] : [])];
}

const checks = new Map<string, CriticCheck>();

/** Add (or replace) a check, available to every workflow by its id. */
export function registerCheck(check: CriticCheck) {
  if (!check.vision && !check.run) throw new Error(`Critic check "${check.id}" needs a run function or a vision id`);
  checks.set(check.id, check);
}

registerCheck({ id: "file", run: ({ take, kind }) => checkTake(take, kind) });
registerCheck({ id: "safe", vision: "safe" });
registerCheck({ id: "no-text", vision: "no_text" });
registerCheck({ id: "single-subject", vision: "single_subject", kinds: ["image"] });
registerCheck({ id: "likeness", vision: "likeness" });

const resolve = (ids: readonly string[]) =>
  ids.map((id) => {
    const check = checks.get(id);
    // an unknown id is a bug in the calling code: throw rather than pass silently
    if (!check) throw new Error(`Unknown critic check "${id}"`);
    return check;
  });

/**
 * Before any credit is spent: throws when a required check can't run at all (content safety in production without a
 * vision model, or a clip without ffmpeg to read its frames). Unknown ids throw too.
 */
export async function preflight(kind: MediaKind, ids: readonly string[]): Promise<void> {
  const list = resolve(ids).filter((c) => !c.kinds || c.kinds.includes(kind));
  if (list.some((c) => c.vision === "safe") && mediaModeration() === "required") await assertVisionReady(kind);
}

export interface Review {
  ok: boolean;
  /** why it was rejected (first failing check, in the order asked) */
  reason?: string;
  /** checks that actually ran and passed */
  passed: string[];
  /** content safety was verified on the picture itself */
  safe: boolean;
}

/** Review a take with the given checks; the first failure (in the order given) is the verdict. */
export async function reviewTake(input: CriticInput, ids: readonly string[] = DEFAULT_CHECKS): Promise<Review> {
  const list = resolve(ids).filter((c) => !c.kinds || c.kinds.includes(input.kind));
  const passed: string[] = [];
  // the cheap checks first: a broken file never reaches the vision model
  for (const c of list.filter((c) => c.run)) {
    const v = await c.run!(input);
    if (!v.ok) return { ok: false, reason: v.reason, passed, safe: false };
    passed.push(c.id);
  }
  const vision = list.filter((c) => c.vision && !(c.vision === "likeness" && !input.reference));
  let safe = false;
  if (vision.length) {
    const verdicts = await visionVerdicts(input, vision.map((c) => c.vision!));
    for (const c of vision) {
      const v = verdicts[c.vision!];
      if (!v) continue; // not checked (no vision model for a quality check): neither passed nor failed
      if (!v.ok) return { ok: false, reason: v.reason, passed, safe: false };
      passed.push(c.id);
      if (c.vision === "safe") safe = true;
    }
  }
  return { ok: true, passed, safe };
}

/** Review a take with the given checks (in order; the first failure is the verdict). */
export async function review(input: CriticInput, ids: readonly string[] = DEFAULT_CHECKS): Promise<Verdict> {
  const r = await reviewTake(input, ids);
  return r.ok ? { ok: true } : { ok: false, reason: r.reason ?? "rejected by the critic" };
}

export { mediaModeration, MediaSafetyError } from "./vision";
