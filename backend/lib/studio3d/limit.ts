import "server-only";

declare global {
  var __pmStudio3dHits: Map<string, number[]> | undefined;
}
const hits = (globalThis.__pmStudio3dHits ??= new Map<string, number[]>());

/** 3D Studio · seconds a user has to wait before doing `what` again; 0: go ahead (a sliding one-minute window). */
export function waitFor(what: string, userId: string, perMinute: number): number {
  const key = `${what}|${userId}`;
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 60_000);
  hits.set(key, recent);
  if (recent.length >= perMinute) return Math.max(1, Math.ceil((60_000 - (now - recent[0])) / 1000));
  recent.push(now);
  return 0;
}
