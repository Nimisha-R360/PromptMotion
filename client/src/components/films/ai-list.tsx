import { useEffect, useState } from "react";
import { Film as FilmIcon, Image as ImageIcon } from "lucide-react";
import { filmsApi, itemUrl } from "@/lib/films-api";
import { cn } from "@/lib/utils";
import type { FilmKind, FilmSummary } from "@backend/lib/film/types";

/** the team's AI pictures or AI films, newest first (shared by everyone, like the kie.ai balance) */
export function useAiList(kind: FilmKind) {
  const [all, setAll] = useState<FilmSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    filmsApi.list().then(
      (list) => alive && setAll(list),
      (e) => alive && setError((e as Error).message || "The server didn't respond."),
    );
    return () => {
      alive = false;
    };
  }, [attempt]);
  return {
    items: all?.filter((f) => f.kind === kind) ?? null,
    error,
    retry: () => {
      setError(null);
      setAll(null);
      setAttempt((n) => n + 1);
    },
    /** change the list here after a rename or delete (no reload) */
    edit: (fn: (list: FilmSummary[]) => FilmSummary[]) => setAll((list) => (list ? fn(list) : list)),
  };
}

/** "2 of 3 pictures made" · "4 shots · 2 videos made" */
export function aiMeta(f: FilmSummary): string {
  if (!f.shots) return "Not written yet";
  if (f.kind === "image") return `${f.clips} of ${f.shots} ${f.shots === 1 ? "picture" : "pictures"} made`;
  return `${f.shots} ${f.shots === 1 ? "shot" : "shots"} · ${f.clips} ${f.clips === 1 ? "video" : "videos"} made`;
}

/** its first picture (a picture, or a film's first storyboard frame), or an icon when nothing is made yet */
export function AiCover({ film, className, fit = "cover" }: { film: FilmSummary; className?: string; fit?: "cover" | "contain" }) {
  const [broken, setBroken] = useState(false);
  const Icon = film.kind === "image" ? ImageIcon : FilmIcon;
  return (
    <span className={cn("flex items-center justify-center overflow-hidden bg-muted/60 text-muted-foreground", className)}>
      {film.cover && !broken ? (
        // eslint-disable-next-line @next/next/no-img-element -- a Vite app: next/image doesn't apply
        <img src={itemUrl(film.id, film.cover)} alt="" loading="lazy" onError={() => setBroken(true)} className={cn("size-full", fit === "cover" ? "object-cover" : "object-contain")} />
      ) : (
        <Icon className="size-6 opacity-60" />
      )}
    </span>
  );
}
