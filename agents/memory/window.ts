/**
 * The short-term window (recent messages replayed to the model each turn): trimmed by count and by size.
 *
 * Trimmed in steps, not one message at a time: when the window is over either limit it is cut to about two thirds of
 * it, and then grows again for several turns before the next cut. Its start, and so the start of every prompt, stays
 * the same between cuts, which is what Claude's prompt cache needs (the cached conversation is a prefix match: sliding
 * the window by one message each turn would make every turn a cache miss). What is cut goes to the rolling summary.
 */

/** the part of a message the window stores (the Strands SDK's MessageData, structurally) */
export interface WindowMessage {
  role: string;
  content: Array<Record<string, unknown>>;
}

/** tool results are shown to the model shortened (agents/director/model.ts toTurns), so count them that way */
const RESULT_CHARS = 400;

/** about how many characters of prompt a message becomes */
export function messageChars(m: WindowMessage): number {
  let n = 0;
  for (const c of m.content) n += "toolResult" in c ? Math.min(JSON.stringify(c.toolResult ?? "").length, RESULT_CHARS) : JSON.stringify(c).length;
  return n;
}

/** a user message the conversation can start with (not tool results answering a call that was cut) */
const startsTurn = (m: WindowMessage) => m.role === "user" && !m.content.some((c) => "toolResult" in c);

/** what is kept after a cut (of the count and size limits) */
const KEEP = 2 / 3;

export function trimWindow<M extends WindowMessage>(messages: M[], window: number, maxChars: number): M[] {
  const size = (ms: M[]) => ms.reduce((n, m) => n + messageChars(m), 0);
  if (messages.length <= window && size(messages) <= maxChars) return messages;
  let out = messages.slice(-Math.max(1, Math.floor(window * KEEP)));
  const budget = Math.floor(maxChars * KEEP);
  while (out.length > 1 && size(out) > budget) out = out.slice(1);
  while (out.length && !startsTurn(out[0])) out = out.slice(1);
  return out;
}
