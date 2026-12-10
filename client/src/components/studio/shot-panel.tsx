"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Clapperboard, ExternalLink, ImageIcon, Loader2, Trash2, Video } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { filmsApi, itemUrl, type StepEstimate } from "@/lib/films-api";
import { creditsLabel, type Film, type FilmItem } from "@backend/lib/film/types";
import type { Studio } from "@/hooks/use-studio";

type MediaKind = "frame" | "clip";
const LABEL: Record<MediaKind, string> = { frame: "Picture", clip: "Clip" };

/**
 * An AI shot's slide (studio ↔ films link, backend/lib/film/project-link.ts): what it shows, its versions, and making a
 * picture (from the shot's description and its characters) or a clip (from the chosen picture) — the same steps,
 * costs and checks as the AI films screen, which has the shot's whole film (its conversation with the film director).
 * The chosen version is what the slide shows.
 */
export function ShotPanel({ studio, index }: { studio: Studio; index: number }) {
  const slide = studio.project?.slides[index];
  const link = slide?.brief.film;
  const [film, setFilm] = useState<Film | null>(null);
  const [confirm, setConfirm] = useState<{ kind: MediaKind; estimate: StepEstimate } | null>(null);
  const [working, setWorking] = useState(false);

  const filmId = link?.filmId;
  const load = useCallback(async () => {
    if (!filmId) return;
    try {
      setFilm(await filmsApi.get(filmId));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [filmId]);
  useEffect(() => {
    if (filmId) filmsApi.get(filmId).then(setFilm, (e) => toast.error((e as Error).message));
  }, [filmId]);

  const shot = film?.plan?.shots.find((s) => s.id === link?.shotId) ?? null;
  const items = film?.items.filter((i) => i.target === link?.shotId && (i.kind === "frame" || i.kind === "clip")) ?? [];
  const running = items.some((i) => i.status === "running");
  // while anything is being made, look again every few seconds
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [running, load]);
  // the slide shows the chosen clip, else the chosen picture: reload the project once the server has caught up
  const shows = items.find((i) => i.kind === "clip" && i.chosen && i.status === "done") ?? items.find((i) => i.kind === "frame" && i.chosen && i.status === "done");
  const { reloadProject } = studio;
  useEffect(() => {
    if (!shows || shows.id === link?.item) return;
    const t = setTimeout(() => void reloadProject(), 1500);
    return () => clearTimeout(t);
  }, [shows, link?.item, reloadProject]);

  if (!slide || !link) return null;

  const ask = async (kind: MediaKind) => {
    setWorking(true);
    try {
      setConfirm({ kind, estimate: await filmsApi.estimate(link.filmId, kind, [link.shotId]) });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setWorking(false);
    }
  };
  const make = async () => {
    if (!confirm) return;
    setWorking(true);
    try {
      const r = await filmsApi.generate(link.filmId, confirm.kind, [link.shotId]);
      setFilm(r.film);
      if (r.skipped.length) toast.warning(r.skipped.map((s) => s.why).join(" "));
      setConfirm(null);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setWorking(false);
    }
  };
  const act = async (fn: () => Promise<Film>) => {
    setWorking(true);
    try {
      setFilm(await fn());
      await reloadProject();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setWorking(false);
    }
  };

  const blocked = confirm?.estimate.jobs.find((j) => j.blocked)?.blocked;
  const hasPicture = items.some((i) => i.kind === "frame" && i.status === "done" && i.chosen);

  return (
    <div className="flex flex-col gap-4 p-4 text-sm">
      <div className="flex items-start gap-2">
        <Clapperboard className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="font-medium">{shot?.title ?? slide.brief.title}</p>
          <p className="mt-0.5 text-xs leading-snug text-muted-foreground">{shot?.action ?? slide.brief.goal}</p>
        </div>
      </div>
      {!film ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" /> Loading the shot…
        </p>
      ) : !shot ? (
        <p className="text-xs text-muted-foreground">This shot was taken out of its film. Remove the slide, or add it back in the AI films screen.</p>
      ) : (
        <>
          {(["frame", "clip"] as const).map((kind) => (
            <Versions
              key={kind}
              kind={kind}
              filmId={link.filmId}
              items={items.filter((i) => i.kind === kind)}
              disabled={working}
              onChoose={(i) => act(() => filmsApi.choose(link.filmId, i.id))}
              onRemove={(i) => act(() => filmsApi.removeItem(link.filmId, i.id))}
              action={
                <Button size="sm" variant="outline" disabled={working || running || (kind === "clip" && !hasPicture)} onClick={() => ask(kind)} title={kind === "clip" && !hasPicture ? "Make (or choose) a picture first: the clip starts from it" : undefined}>
                  {kind === "frame" ? <ImageIcon /> : <Video />} Make {LABEL[kind].toLowerCase()}
                </Button>
              }
            />
          ))}
          {confirm && (
            <div role="alertdialog" aria-label={`Make the ${LABEL[confirm.kind].toLowerCase()}`} className="flex flex-col gap-2 rounded-lg border p-3">
              {blocked ? (
                <p className="text-xs text-destructive">{blocked}</p>
              ) : (
                <p className="text-xs">
                  Costs about <strong>{creditsLabel(confirm.estimate.estimate)}</strong>
                  {confirm.estimate.balance != null && <span className="text-muted-foreground"> · balance {creditsLabel(confirm.estimate.balance)}</span>}
                </p>
              )}
              <div className="flex gap-2">
                <Button size="sm" disabled={working || !!blocked} onClick={make}>
                  {working && <Loader2 className="animate-spin" />} Make it
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirm(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </>
      )}
      <a href={`/films?f=${encodeURIComponent(link.filmId)}`} className="flex w-fit items-center gap-1.5 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
        <ExternalLink className="size-3.5" /> Open the whole film (its shots, characters and director)
      </a>
    </div>
  );
}

function Versions({
  kind,
  filmId,
  items,
  disabled,
  onChoose,
  onRemove,
  action,
}: {
  kind: MediaKind;
  filmId: string;
  items: FilmItem[];
  disabled: boolean;
  onChoose: (i: FilmItem) => void;
  onRemove: (i: FilmItem) => void;
  action: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2" aria-label={`${LABEL[kind]} versions`}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-medium">{LABEL[kind]}</h3>
        {action}
      </div>
      {items.length === 0 ? (
        <p className="text-xs text-muted-foreground">{kind === "frame" ? "No picture yet." : "No clip yet: the slide shows the picture until there is one."}</p>
      ) : (
        <ul className="grid grid-cols-2 gap-2">
          {[...items].reverse().map((i) => (
            <li key={i.id} className={cn("group relative overflow-hidden rounded-lg border bg-muted", i.chosen && "ring-2 ring-foreground")}>
              <span className="relative block aspect-video">
                {i.status === "done" ? (
                  kind === "clip" ? (
                    <video src={`${itemUrl(filmId, i.id)}#t=0.1`} muted playsInline preload="metadata" controls className="absolute inset-0 size-full object-cover" />
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={itemUrl(filmId, i.id)} alt="" loading="lazy" className="absolute inset-0 size-full object-cover" />
                  )
                ) : (
                  <span className="absolute inset-0 flex items-center justify-center p-2 text-center text-[10px] leading-tight text-muted-foreground">
                    {i.status === "running" ? <Loader2 className="size-4 animate-spin" /> : (i.error ?? "Failed")}
                  </span>
                )}
              </span>
              <span className="flex items-center justify-between gap-1 px-1.5 py-1 text-[10px]">
                {i.chosen ? (
                  <span className="flex items-center gap-1 font-medium">
                    <Check className="size-3" /> On the slide
                  </span>
                ) : (
                  <button type="button" disabled={disabled || i.status !== "done"} onClick={() => onChoose(i)} className="underline-offset-2 hover:underline disabled:opacity-50">
                    Use this
                  </button>
                )}
                {i.status !== "running" && (
                  <button type="button" disabled={disabled} onClick={() => onRemove(i)} aria-label={`Remove this ${LABEL[kind].toLowerCase()}`} title="Remove" className="text-muted-foreground hover:text-destructive disabled:opacity-50">
                    <Trash2 className="size-3" />
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
