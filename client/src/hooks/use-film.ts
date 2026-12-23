import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { filmsApi, type KieStatus } from "@/lib/films-api";
import { balanceLabel, STEP_LABEL } from "@/components/films/budget";
import { creditsLabel, type Film, type FilmItemKind } from "@backend/lib/film/types";

/** a paid step this many credits or more asks first (every video asks) */
const CONFIRM_FROM = 20;

interface Batch {
  kind: FilmItemKind;
  ids: Set<string>;
}

export interface StepConfirm {
  title: string;
  text: string;
  go: () => void;
  /** shown as a list under the text (e.g. what the check before a video found) */
  list?: string[];
  /** the main button (default "Make them") */
  action?: string;
  /** a second choice next to it (e.g. "Fix it first") */
  other?: { label: string; go: () => void };
}

/** what a finished step cost, with the balance left (shown in the chat and as a toast) */
export interface StepReport {
  at: string;
  text: string;
  failed: boolean;
}

/**
 * One AI film, open: loaded, looked at again every few seconds while something is being made, saved, and its paid
 * steps started (with their cost shown first, and reported with the balance left when they finish).
 */
export function useFilm(filmId: string, onKie: (s: KieStatus) => void) {
  const [film, setFilm] = useState<Film | null>(null);
  const [confirm, setConfirm] = useState<StepConfirm | null>(null);
  const [reports, setReports] = useState<StepReport[]>([]);
  const batches = useRef<Batch[]>([]);

  const load = useCallback(async () => {
    try {
      setFilm(await filmsApi.get(filmId));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [filmId]);
  useEffect(() => {
    filmsApi.get(filmId).then(setFilm, (e) => toast.error((e as Error).message));
  }, [filmId]);

  // while anything is being made or checked, look again every few seconds
  const running = film?.items.some((i) => i.status === "running" || i.check?.status === "running" || i.ready?.status === "running") ?? false;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [running, load]);

  // a step finished: report what it cost and the balance left
  useEffect(() => {
    if (!film) return;
    const done = batches.current.filter((b) => [...b.ids].every((id) => film.items.find((i) => i.id === id)?.status !== "running"));
    if (!done.length) return;
    batches.current = batches.current.filter((b) => !done.includes(b));
    void (async () => {
      const status = await filmsApi.kie().catch(() => null);
      if (status) onKie(status);
      for (const b of done) {
        const items = film.items.filter((i) => b.ids.has(i.id));
        const ok = items.filter((i) => i.status === "done").length;
        const failed = items.length - ok;
        const credits = items.reduce((t, i) => t + i.credits, 0);
        const label = film.kind === "image" && b.kind === "frame" ? "Pictures" : STEP_LABEL[b.kind];
        const text = `${label}: ${ok} made${failed ? `, ${failed} failed` : ""} · cost ${creditsLabel(credits)}${status?.credits != null ? ` · balance left ${balanceLabel(status.credits)}` : ""}`;
        setReports((r) => [...r, { at: new Date().toISOString(), text, failed: failed > 0 }]);
        (failed ? toast.warning : toast.success)(text, { duration: 10_000 });
      }
    })();
  }, [film, onKie]);

  const save = useCallback(
    async (patch: Parameters<typeof filmsApi.update>[1]) => {
      try {
        setFilm(await filmsApi.update(filmId, patch));
      } catch (e) {
        toast.error((e as Error).message);
      }
    },
    [filmId],
  );

  /**
   * Start a step; paid ones over CONFIRM_FROM credits (and every video) ask first, unless `ask` is false (the person
   * already agreed to the cost). Resolves true when something was started. `changes`: pictures to change instead of
   * drawing them again, with what to change, by shot id (edit mode: the same price), or for videos the person's words
   * from the Change box; `matches`: the other shot each picture's change copies from.
   */
  const make = useCallback(
    async (kind: FilmItemKind, targets: string[], what: string, ask = true, changes?: Record<string, string>, matches?: Record<string, string>): Promise<boolean> => {
      if (!targets.length) return false;
      try {
        const est = await filmsApi.estimate(filmId, kind, targets);
        // a credit limit set by an admin stops it before anyone is asked to approve the cost
        if (est.limit) {
          toast.error(est.limit, { duration: 12_000 });
          return false;
        }
        const blocked = est.jobs.filter((j) => j.blocked);
        if (est.jobs.length === blocked.length) {
          toast.info(blocked[0]?.blocked ?? "Nothing to make.");
          return false;
        }
        const start = async (): Promise<boolean> => {
          try {
            const r = await filmsApi.generate(filmId, kind, targets, changes, matches);
            setFilm(r.film);
            const ids = new Set(r.film.items.filter((i) => i.kind === kind && i.status === "running" && targets.includes(i.target)).map((i) => i.id));
            if (ids.size) batches.current.push({ kind, ids });
            toast.info(`Started ${r.started} ${what} · about ${creditsLabel(r.estimate)}${r.skipped.length ? ` · ${r.skipped.length} skipped (${r.skipped[0].why})` : ""}`);
            return r.started > 0;
          } catch (e) {
            toast.error((e as Error).message, { duration: 10_000 });
            return false;
          }
        };
        const paid = est.estimate > 0;
        if (ask && paid && (kind === "clip" || est.estimate >= CONFIRM_FROM)) {
          setConfirm({
            title: `Make ${est.jobs.length - blocked.length} ${what}?`,
            text: `About ${creditsLabel(est.estimate)} from the team's kie.ai balance${est.balance != null ? ` (${balanceLabel(est.balance)} left)` : ""}.${blocked.length ? ` ${blocked.length} can't be made yet: ${blocked[0].blocked}` : ""}`,
            go: () => void start(),
          });
          return false;
        }
        return await start();
      } catch (e) {
        toast.error((e as Error).message);
        return false;
      }
    },
    [filmId],
  );

  return { film, setFilm, load, save, make, confirm, setConfirm, reports };
}
