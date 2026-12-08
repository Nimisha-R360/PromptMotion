import { Image as ImageIcon, Presentation, Video, type LucideIcon } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type { FilmKind } from "@backend/lib/film/types";

/** what a new piece of work is: an animated slide video (the studio), AI pictures, or an AI film */
export type MakeKind = "slides" | "image" | "video";

export const MAKE_KINDS: { id: MakeKind; label: string; icon: LucideIcon; what: string; cost: string }[] = [
  { id: "slides", label: "Slides", icon: Presentation, what: "An animated slide video with a voice-over, made in the studio", cost: "Uses the app's AI, no kie.ai credits" },
  { id: "image", label: "Image", icon: ImageIcon, what: "Social posts, banners and product shots, made by AI", cost: "About 4 credits ($0.02) a picture" },
  { id: "video", label: "Video", icon: Video, what: "A short AI film with characters, voices and real motion", cost: "About 80 credits ($0.40) for 15 seconds" },
];

/** Image → an AI picture set, Video → an AI film (both are "films" on the server) */
export const filmKindOf = (k: MakeKind): FilmKind => (k === "image" ? "image" : "film");
export const makeKindOf = (k: FilmKind): MakeKind => (k === "image" ? "image" : "video");

/** "Slides · Image · Video": which kind to make */
export function KindSwitch({ value, onChange, kinds = MAKE_KINDS, className }: { value: MakeKind; onChange: (k: MakeKind) => void; kinds?: typeof MAKE_KINDS; className?: string }) {
  return (
    <div role="radiogroup" aria-label="What to make" className={cn("inline-flex rounded-lg border bg-muted/40 p-0.5", className)}>
      {kinds.map(({ id, label, icon: Icon, what }) => {
        const on = value === id;
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={on}
            title={what}
            onClick={() => onChange(id)}
            className={cn(
              "flex h-7 items-center gap-1.5 rounded-md px-3 text-[13px] transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              on ? "bg-background font-medium text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className={cn("size-4", on && "text-primary")} /> {label}
          </button>
        );
      })}
    </div>
  );
}

/** asked when "New" is pressed: slides, an image or a video */
export function NewChooser({ open, onOpenChange, onPick }: { open: boolean; onOpenChange: (open: boolean) => void; onPick: (kind: MakeKind) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>What do you want to make?</DialogTitle>
          <DialogDescription>You describe it next. Nothing is spent until you approve a step.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-2 sm:grid-cols-3">
          {MAKE_KINDS.map(({ id, label, icon: Icon, what, cost }) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                onOpenChange(false);
                onPick(id);
              }}
              className="flex flex-col items-start gap-2 rounded-xl border p-4 text-left transition-colors duration-150 hover:border-primary/50 hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <span className="flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <Icon className="size-5" />
              </span>
              <span className="font-medium">{label}</span>
              <span className="text-xs text-muted-foreground">{what}</span>
              <span className="mt-auto pt-1 text-xs text-muted-foreground/80">{cost}</span>
            </button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
