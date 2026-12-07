import "server-only";
import type { MessageData } from "@strands-agents/sdk";
import { getWindow, listMemories, listSignals, markUsed, recallMemories, type ComponentSignal, type MemoryOwner, type RecalledMemory } from "@backend/lib/data/memory";
import { embed, embeddingsEnabled, relevanceFloor } from "@backend/lib/memory/embeddings";
import { getComponent } from "@backend/runtime/registry";
import { memoryProfile, type MemoryProfile } from "./profile";

/**
 * Read path: everything the Director sees from memory on a turn, built deterministically within the profile's
 * budgets. Fails open — if recall breaks, the turn runs on the window alone.
 */
export interface MemoryContext {
  profile: MemoryProfile;
  /** short-term window to replay (already trimmed when it was saved) */
  messages: MessageData[];
  /** window version read, for the optimistic save at the end of the turn */
  version: number;
  /** text for the dynamic part of the system prompt ("" when there is nothing to recall) */
  block: string;
  /** recalled memory ids (stored with the reply for "why", and counted as hits) */
  usedIds: string[];
}

/** A component the user rejected at least twice (and more often than they approved it). */
export const keepsRejecting = (s: ComponentSignal) => s.rejected >= 2 && s.rejected > s.approved;

/** Embed the message unless it takes longer than the budget (a cold local model keeps loading for next time). */
async function queryVector(text: string, budgetMs: number): Promise<number[] | null> {
  if (!embeddingsEnabled()) return null;
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), budgetMs));
  return Promise.race([embed([text]).then((v) => v?.[0] ?? null), timeout]);
}

function render(memories: RecalledMemory[], avoided: string[], summary: string, p: MemoryProfile): { block: string; used: string[] } {
  const lines: string[] = [];
  const used: string[] = [];
  let budget = p.memoryChars;
  for (const m of memories) {
    const line = `- ${m.kind === "avoid" ? "avoid: " : m.kind === "constraint" ? "rule: " : ""}${m.content}`;
    // a line that doesn't fit is skipped, not the end: shorter memories after it still get in
    if (line.length > budget) continue;
    budget -= line.length;
    lines.push(line);
    used.push(m.id);
  }
  if (avoided.length) lines.push(`- effects the user keeps rejecting: ${avoided.slice(0, 6).join(", ")}`);
  const parts: string[] = [];
  if (lines.length) parts.push(`MEMORY (what the user wants for this video — follow it unless their new message says otherwise)\n${lines.join("\n")}`);
  if (summary.trim()) parts.push(`EARLIER IN THIS CHAT (summary)\n${summary.trim().slice(-p.summaryChars)}`);
  return { block: parts.join("\n\n"), used };
}

export async function loadMemoryContext(owner: MemoryOwner, message: string, profileOverride?: MemoryProfile): Promise<MemoryContext> {
  const profile = profileOverride ?? (await memoryProfile());
  const window = await getWindow(owner.projectId);
  const base: MemoryContext = { profile, messages: window.messages as MessageData[], version: window.version, block: "", usedIds: [] };
  try {
    const vector = await queryVector(message, profile.embedBudgetMs);
    const [memories, signals] = await Promise.all([
      recallMemories(owner, {
        text: message,
        vector,
        limit: profile.maxMemories,
        minRelevance: relevanceFloor(),
        relativeCutoff: profile.relativeCutoff,
        rules: profile.rules,
      }),
      listSignals(owner.projectId),
    ]);
    const avoided = signals.filter(keepsRejecting).map((s) => getComponent(s.componentId)?.name ?? s.componentId);
    const { block, used } = render(memories, avoided, window.summary, profile);
    void markUsed(used).catch(() => {});
    return { ...base, block, usedIds: used };
  } catch (e) {
    console.warn("[memory] recall failed, continuing without long-term memory:", (e as Error).message);
    return { ...base, block: window.summary ? render([], [], window.summary, profile).block : "" };
  }
}

/** What the slide designer should honour (it has no chat context of its own). */
export interface DesignerMemory {
  /** component ids to keep out of new designs */
  avoid: string[];
  /** the user's standing preferences and rules, as short lines */
  notes: string[];
}

export async function designerMemory(owner: MemoryOwner): Promise<DesignerMemory> {
  try {
    const [memories, signals] = await Promise.all([listMemories(owner), listSignals(owner.projectId)]);
    const notes = memories
      .filter((m) => m.kind === "preference" || m.kind === "constraint" || m.kind === "avoid")
      .sort((a, b) => Number(b.source === "explicit") - Number(a.source === "explicit") || b.confidence - a.confidence)
      .slice(0, 8)
      .map((m) => m.content);
    return { avoid: signals.filter(keepsRejecting).map((s) => s.componentId), notes };
  } catch (e) {
    console.warn("[memory] designer memory unavailable:", (e as Error).message);
    return { avoid: [], notes: [] };
  }
}
