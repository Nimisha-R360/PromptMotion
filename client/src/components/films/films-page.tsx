import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { filmsApi, type KieStatus } from "@/lib/films-api";
import type { FilmKind } from "@backend/lib/film/types";
import { FilmChat } from "./film-chat";

/**
 * One AI film or set of AI pictures, open (?f=<id>): its conversation. They're started, listed and found on Home
 * (Image or Video) and on the Videos page; Back returns there.
 */
export function FilmsPage({ filmId, onBack }: { filmId: string; onBack: (kind: FilmKind) => void }) {
  const [kie, setKie] = useState<KieStatus | null>(null);
  useEffect(() => {
    filmsApi.kie().then(setKie, (e) => toast.error((e as Error).message));
  }, []);
  return <FilmChat filmId={filmId} kie={kie} onKie={setKie} onBack={onBack} />;
}

export function Pick({ label, value, onChange, options, disabled }: { label: string; value: string; onChange: (v: string) => void; options: (readonly [string, string])[]; disabled?: boolean }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-sm">
      {label}
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map(([v, l]) => (
            <SelectItem key={v} value={v}>
              {l}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  );
}
