import { checkTake } from "@agents/flow/critic";
import type { MediaKind, MediaResult } from "@agents/generators/common";

/**
 * Critic agent (reusable subagent): reviews a generated take and says whether it can be used. Workflows choose which
 * checks run; each check is a small module registered by id, so new ones (a vision model judging prompt adherence,
 * likeness to a character, style, artefacts) plug in with registerCheck() without changing any caller.
 *
 * Built in:
 *   "file" — the technical check (agents/flow/critic.ts): the file really is an image / video of the requested kind,
 *            not empty or truncated, and a clip has a length.
 */

export type Verdict = { ok: true } | { ok: false; reason: string };

export interface CriticInput {
  kind: MediaKind;
  take: MediaResult;
  /** the prompt the take was made from (for checks that compare the result with what was asked) */
  prompt?: string;
}

export interface CriticCheck {
  id: string;
  /** which media the check applies to (default: both) */
  kinds?: MediaKind[];
  run: (input: CriticInput) => Verdict | Promise<Verdict>;
}

export const DEFAULT_CHECKS = ["file"] as const;

const checks = new Map<string, CriticCheck>();

/** Add (or replace) a check, available to every workflow by its id. */
export function registerCheck(check: CriticCheck) {
  checks.set(check.id, check);
}

registerCheck({ id: "file", run: ({ take, kind }) => checkTake(take, kind) });

/**
 * Review a take with the given checks (in order; the first failure is the verdict). Unknown check ids are an error in
 * the calling code, so they throw rather than pass silently.
 */
export async function review(input: CriticInput, ids: readonly string[] = DEFAULT_CHECKS): Promise<Verdict> {
  for (const id of ids) {
    const check = checks.get(id);
    if (!check) throw new Error(`Unknown critic check "${id}"`);
    if (check.kinds && !check.kinds.includes(input.kind)) continue;
    const verdict = await check.run(input);
    if (!verdict.ok) return verdict;
  }
  return { ok: true };
}
