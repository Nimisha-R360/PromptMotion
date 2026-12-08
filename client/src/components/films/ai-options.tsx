import { Palette, Proportions, Timer, type LucideIcon } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type { AiChoices } from "@/lib/films-api";
import { FILM_STYLES, creditsLabel, type FilmAspect, type FilmKind, type FilmStyle } from "@backend/lib/film/types";

// The options of a new picture or AI video, picked before starting (Home's box and the Studio's start screen).
// "auto": the AI decides from the description.
const AUTO = "auto";
const SIZES: (readonly [string, string])[] = [
  [AUTO, "Auto"],
  ["1:1", "Square 1:1"],
  ["4:5", "Portrait 4:5"],
  ["9:16", "Story 9:16"],
  ["16:9", "Wide 16:9"],
];
const SHAPES: (readonly [string, string])[] = [
  [AUTO, "Auto"],
  ["16:9", "Wide 16:9"],
  ["9:16", "Vertical 9:16"],
];
const STYLES: (readonly [string, string])[] = [[AUTO, "Auto"], ...FILM_STYLES.map((s) => [s.id, s.label] as const)];
const LENGTHS: (readonly [string, string])[] = [
  ["15", "15 s"],
  ["30", "30 s"],
  ["60", "60 s"],
];
const picked = <T extends string>(v: string) => (v === AUTO ? undefined : (v as T));

/** what was picked; kept while the kind switches. seconds: null until picked (15 s, unless the description says otherwise) */
export interface AiPicks {
  size: string;
  shape: string;
  style: string;
  seconds: number | null;
}
export const NO_PICKS: AiPicks = { size: AUTO, shape: AUTO, style: AUTO, seconds: null };

/** the settings the new picture or AI video starts with (anything left on Auto: the AI decides) */
export function aiChoices(kind: FilmKind, p: AiPicks): AiChoices {
  return kind === "image"
    ? { aspect: picked<FilmAspect>(p.size), style: picked<FilmStyle>(p.style) }
    : { aspect: picked<FilmAspect>(p.shape), style: picked<FilmStyle>(p.style), seconds: p.seconds ?? undefined };
}

/** "about 4 credits ($0.02) a picture" · "about 160 credits ($0.80) for 30 seconds" (about 80 credits for 15 seconds with the cheapest models) */
export function aiCost(kind: FilmKind, p: AiPicks): string {
  if (kind === "image") return "about 4 credits ($0.02) a picture";
  const s = p.seconds ?? 15;
  return `about ${creditsLabel(Math.round((s / 15) * 80))} for ${s} seconds`;
}

/** the option chips: Size and Style for a picture; Length, Shape and Style for an AI video */
export function AiOptions({ kind, value, onChange, disabled }: { kind: FilmKind; value: AiPicks; onChange: (p: AiPicks) => void; disabled?: boolean }) {
  const set = (patch: Partial<AiPicks>) => onChange({ ...value, ...patch });
  if (kind === "image")
    return (
      <>
        <Option icon={Proportions} label="Size" value={value.size} onChange={(size) => set({ size })} options={SIZES} disabled={disabled} />
        <Option icon={Palette} label="Style" value={value.style} onChange={(style) => set({ style })} options={STYLES} disabled={disabled} />
      </>
    );
  return (
    <>
      <Option icon={Timer} label="Length" value={String(value.seconds ?? 15)} on={value.seconds !== null} onChange={(v) => set({ seconds: Number(v) })} options={LENGTHS} disabled={disabled} />
      <Option icon={Proportions} label="Shape" value={value.shape} onChange={(shape) => set({ shape })} options={SHAPES} disabled={disabled} />
      <Option icon={Palette} label="Style" value={value.style} onChange={(style) => set({ style })} options={STYLES} disabled={disabled} />
    </>
  );
}

/** one option as a chip that opens a list; highlighted once something is picked */
function Option({
  icon: Icon,
  label,
  value,
  on = value !== AUTO,
  onChange,
  options,
  disabled,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  on?: boolean;
  onChange: (v: string) => void;
  options: (readonly [string, string])[];
  disabled?: boolean;
}) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger
        aria-label={label}
        className={cn(
          "h-8 gap-1.5 px-3 text-[13px] focus-visible:ring-2 dark:bg-transparent",
          on ? "border-primary/50 bg-primary/10 text-foreground dark:bg-primary/10" : "text-muted-foreground hover:bg-accent hover:text-foreground dark:hover:bg-accent",
        )}
      >
        <Icon className={cn("size-4", on && "text-primary")} />
        <span>{label}:</span>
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
  );
}
