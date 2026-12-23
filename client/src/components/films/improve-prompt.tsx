import { useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { filmsApi, type AiChoices } from "@/lib/films-api";
import { cn } from "@/lib/utils";
import type { FilmKind } from "@backend/lib/film/types";

/**
 * "Improve": rewrites the idea in the box as a fuller request (who it's for, the feel, the length and shape, what we
 * see, the words on screen, how it ends), using the brand kit. The new text replaces the old in the box, to edit
 * before sending; Undo puts the old one back. The app's text AI, 1 or 2 cents; nothing is made.
 */
export function ImprovePrompt({
  kind,
  text,
  choices,
  onText,
  disabled,
  compact,
  className,
}: {
  kind: FilmKind;
  text: string;
  choices?: AiChoices;
  onText: (text: string) => void;
  disabled?: boolean;
  /** just the icon (next to a chat's Send button) */
  compact?: boolean;
  className?: string;
}) {
  const [busy, setBusy] = useState(false);
  const ready = text.trim().length >= 3;
  const improve = async () => {
    const before = text;
    setBusy(true);
    try {
      const { text: better } = await filmsApi.improve({ text: before.trim(), kind, ...choices });
      if (better.trim() === before.trim()) {
        toast("It already says what's needed.");
        return;
      }
      onText(better);
      toast.success("Improved: change anything you like before you send it.", { action: { label: "Undo", onClick: () => onText(before) } });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const label = busy ? "Improving…" : "Improve";
  const title = ready
    ? "Rewrite your idea as a fuller request: who it's for, the feel, the length and shape, what we see (who is in it and what they hold), the words on screen and how it ends. You can edit it before sending. Costs 1 or 2 cents."
    : "Type your idea first, then improve it";
  return (
    <button
      type="button"
      onClick={improve}
      disabled={disabled || busy || !ready}
      title={title}
      aria-label={compact ? label : undefined}
      className={cn(
        "flex shrink-0 items-center gap-2 rounded-lg text-[13px] text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50",
        compact ? "size-9 justify-center border" : "h-8 px-3",
        className,
      )}
    >
      {busy ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
      {!compact && label}
    </button>
  );
}
