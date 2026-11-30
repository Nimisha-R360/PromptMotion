import "server-only";
import { deleteMemories, listMemories, upsertMemory, type MemoryKind, type MemoryOwner } from "@backend/lib/data/memory";
import { isSafeMemory } from "./safety";

/**
 * Explicit memory: the user says what to remember or forget. Handled on the request path, without a model call, so
 * the rule already applies to the turn that states it ("never use neon — and redesign slide 2").
 *
 *   "remember that the brand colour is #0A84FF"   → stored, the turn is answered directly
 *   "forget what I said about neon"               → matching memories deleted, answered directly
 *   "never use neon effects, make slide 2 bolder" → the rule is stored, the agent still handles the request
 */

const REMEMBER = /^\s*(?:please\s+)?(?:remember|note|keep in mind|don'?t forget)\b[\s,:]*(?:that\s+)?([\s\S]+)$/i;
const FORGET = /^\s*(?:please\s+)?(?:forget|stop remembering|disregard|ignore)\b(?:\s+(?:about|that|what i said(?: about)?|the (?:rule|note) (?:about|that)))?\s*([\s\S]*)$/i;
/** a standing rule inside a longer message */
const RULE = /\b(always|never|from now on|going forward|in (?:the )?future|every time|don'?t ever|do not ever|for every slide|on all slides)\b/i;
const NEGATIVE = /\b(never|don'?t|do not|avoid|no more|without)\b/i;
const STOP = new Set("the a an and or but to of for on in at with my our your this that it is are be please always never from now going forward future every time slide slides video".split(" "));

export type ExplicitResult = { op: "remember"; content: string; only: boolean } | { op: "forget"; deleted: string[]; only: true } | null;

const clean = (t: string) => t.replace(/\s+/g, " ").trim().replace(/[.!]+$/, "").slice(0, 200);
const words = (t: string) => [...new Set(t.toLowerCase().match(/[\p{L}\p{N}#]+/gu) ?? [])].filter((w) => w.length > 2 && !STOP.has(w));
const keyFor = (content: string) => `explicit:${words(content).sort().slice(0, 6).join("-") || "note"}`;

function parse(message: string): { op: "remember"; content: string; only: boolean } | { op: "forget"; target: string } | null {
  const m = message.trim();
  const forget = m.match(FORGET);
  if (forget && /^(forget|stop remembering)/i.test(m)) return { op: "forget", target: clean(forget[1] ?? "") };
  const remember = m.match(REMEMBER);
  if (remember) return { op: "remember", content: clean(remember[1]), only: true };
  // a rule in a longer request: keep only the sentence that states it
  const sentence = m.split(/(?<=[.!?;\n])\s+/).find((s) => RULE.test(s));
  if (sentence) return { op: "remember", content: clean(sentence), only: false };
  return null;
}

/** Detect and apply an explicit memory instruction. `only` = the message was nothing but that instruction. */
export async function applyExplicitMemory(owner: MemoryOwner, message: string, turnId: string, sourceMessageId?: number | null): Promise<ExplicitResult> {
  const p = parse(message);
  if (!p) return null;
  if (p.op === "remember") {
    if (p.content.length < 4 || !isSafeMemory(p.content)) return null;
    const kind: MemoryKind = NEGATIVE.test(p.content) ? "avoid" : RULE.test(p.content) ? "constraint" : "preference";
    await upsertMemory({
      owner,
      scope: "project", // user-scoped once accounts exist
      kind,
      key: keyFor(p.content),
      content: p.content,
      confidence: 1,
      source: "explicit",
      sourceMessageId,
      actor: "explicit",
      turnId,
    });
    return p;
  }
  // forget: the memories that share most of the named words, or the newest one for "forget that"
  const all = await listMemories(owner);
  const target = words(p.target);
  const ids = target.length
    ? all
        .filter((m) => {
          const have = new Set(words(m.content));
          return target.filter((w) => have.has(w)).length / target.length >= 0.5;
        })
        .map((m) => m.id)
    : all.slice(0, 1).map((m) => m.id);
  const gone = all.filter((m) => ids.includes(m.id)).map((m) => m.content);
  await deleteMemories(owner, ids, "explicit", turnId);
  return { op: "forget", deleted: gone, only: true };
}
