import { useState } from "react";
import { Ban, Brain, Lightbulb, ListChecks, Loader2, Pin, ThumbsDown, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { api, type MemoryItem, type ProjectMemory, type Registry } from "@/lib/api";

const KIND: Record<MemoryItem["kind"], { label: string; icon: typeof Brain; tone: string }> = {
  constraint: { label: "Rule", icon: Pin, tone: "text-primary" },
  avoid: { label: "Avoid", icon: Ban, tone: "text-rose-500 dark:text-rose-400" },
  preference: { label: "Preference", icon: Lightbulb, tone: "text-amber-600 dark:text-amber-300" },
  decision: { label: "Decision", icon: ListChecks, tone: "text-emerald-600 dark:text-emerald-400" },
  fact: { label: "Fact", icon: Brain, tone: "text-sky-600 dark:text-sky-400" },
};

/** What the Director agent remembers about this video, with a way to forget any of it. */
export function MemoryDialog({
  open,
  onOpenChange,
  projectId,
  memory,
  registry,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  memory: ProjectMemory | null;
  registry: Registry | null;
  onChanged: () => void;
}) {
  const [removing, setRemoving] = useState<string | null>(null);
  const memories = memory?.memories ?? [];
  // effects the user keeps rejecting (rejected at least twice, more often than approved) are kept out of new designs
  const avoided = (memory?.signals ?? []).filter((s) => s.rejected >= 2 && s.rejected > s.approved);
  const forget = async (m: MemoryItem) => {
    setRemoving(m.id);
    try {
      await api.forgetMemory(projectId, m.id);
      onChanged();
      toast.success("Forgotten");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setRemoving(null);
    }
  };
  const empty = !memories.length && !avoided.length && !memory?.summary;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Brain className="size-4 text-primary" /> What the Director remembers
          </DialogTitle>
          <DialogDescription>Rules and preferences for this video. Say “remember …” or “never …” in the chat to add one, or forget any of them here.</DialogDescription>
        </DialogHeader>
        <ScrollArea className="max-h-[60vh]">
          <div className="flex flex-col gap-4 pr-2">
            {empty && <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">Nothing remembered yet.</p>}
            {memories.length > 0 && (
              <ul className="flex flex-col gap-1.5">
                {memories.map((m) => {
                  const k = KIND[m.kind];
                  return (
                    <li key={m.id} className="group flex items-start gap-2.5 rounded-lg border bg-card/60 px-3 py-2">
                      <k.icon className={`mt-0.5 size-3.5 shrink-0 ${k.tone}`} />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm">{m.content}</span>
                        <span className="text-[11px] text-muted-foreground">
                          {k.label} · {m.source === "explicit" ? "you said it" : m.source === "signal" ? "learned" : "picked up from the chat"}
                        </span>
                      </span>
                      <button
                        type="button"
                        aria-label={`Forget “${m.content}”`}
                        title="Forget"
                        disabled={removing === m.id}
                        onClick={() => forget(m)}
                        className="rounded p-1 text-muted-foreground opacity-60 transition-opacity group-hover:opacity-100 hover:bg-destructive/15 hover:text-destructive focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      >
                        {removing === m.id ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {avoided.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <ThumbsDown className="size-3.5" /> Effects you keep rejecting (left out of new designs)
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {avoided.map((s) => (
                    <span key={s.componentId} className="rounded-md border px-2 py-0.5 text-xs">
                      {registry?.components.find((c) => c.id === s.componentId)?.name ?? s.componentId}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {memory?.summary && (
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">Earlier in the chat</span>
                <p className="rounded-lg bg-muted/40 p-3 text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground">{memory.summary}</p>
              </div>
            )}
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
