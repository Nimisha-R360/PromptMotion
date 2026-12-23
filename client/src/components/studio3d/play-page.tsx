import { useEffect, useState } from "react";
import type { GameBundle } from "@backend/lib/studio3d/scene-types";
import { GameView } from "./engine/game-view";

/** /play/<token>: a published 3D Studio build. Public: no sign-in, and nothing of the app around it. */
export default function PlayPage({ token }: { token: string }) {
  const [bundle, setBundle] = useState<GameBundle | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    fetch(`/api/3d/play/${encodeURIComponent(token)}`)
      .then(async (r) => {
        const body = await r.json().catch(() => null);
        if (!r.ok) throw new Error(body?.error?.message ?? "This game can't be loaded right now.");
        return body as GameBundle;
      })
      .then((b) => {
        if (!alive) return;
        document.title = b.title;
        setBundle(b);
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [token]);
  return (
    <main className="fixed inset-0 bg-[#0b0d12] text-white">
      {bundle ? <GameView bundle={bundle} /> : <p className="flex h-full items-center justify-center p-6 text-center text-sm text-white/80">{error ?? "Loading…"}</p>}
    </main>
  );
}
