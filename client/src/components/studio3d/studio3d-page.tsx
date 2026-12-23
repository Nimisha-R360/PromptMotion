import { useEffect, useState } from "react";
import { formatDistanceToNow } from "date-fns";
import { Box, Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { studio3dApi } from "@/lib/studio3d-api";
import type { DesignSummary } from "@backend/lib/studio3d/scene-types";
import { DesignEditor } from "./design-editor";

/**
 * 3D Studio (/3d): the user's 3D designs; /3d?d=<id> opens one in the editor (chat with the 3D agent + the scene).
 * Its own tab, separate from the video tools.
 */
export default function Studio3dPage({ designId, onOpen, onBack }: { designId: string | null; onOpen: (id: string) => void; onBack: () => void }) {
  if (designId) return <DesignEditor key={designId} designId={designId} onBack={onBack} />;
  return <DesignList onOpen={onOpen} />;
}

function DesignList({ onOpen }: { onOpen: (id: string) => void }) {
  const [designs, setDesigns] = useState<DesignSummary[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [confirm, setConfirm] = useState<DesignSummary | null>(null);

  useEffect(() => {
    let alive = true;
    studio3dApi
      .list()
      .then((d) => alive && setDesigns(d))
      .catch((e) => {
        if (!alive) return;
        toast.error(`Could not load your designs: ${e.message}`);
        setDesigns([]);
      });
    return () => {
      alive = false;
    };
  }, []);

  const create = async () => {
    setCreating(true);
    try {
      onOpen((await studio3dApi.create()).id);
    } catch (e) {
      toast.error((e as Error).message);
      setCreating(false);
    }
  };

  const remove = async () => {
    const d = confirm;
    setConfirm(null);
    if (!d) return;
    try {
      await studio3dApi.remove(d.id);
      setDesigns((prev) => prev?.filter((x) => x.id !== d.id) ?? null);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-6">
      <div className="flex items-center gap-3">
        <div className="flex-1">
          <h1 className="text-xl font-semibold tracking-tight">3D Studio</h1>
          <p className="text-sm text-muted-foreground">Build a place, a product or a game: by hand, or by describing it to the agent. Then play it, share it or take it with you.</p>
        </div>
        <Button onClick={create} disabled={creating}>
          {creating ? <Loader2 className="animate-spin" /> : <Plus />} New design
        </Button>
      </div>

      {!designs ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> Loading…
        </p>
      ) : !designs.length ? (
        <button type="button" onClick={create} disabled={creating} className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-12 text-center transition-colors hover:border-primary/40 hover:bg-accent/40">
          <Box className="size-8 text-primary" />
          <span className="font-medium">Start your first 3D design</span>
          <span className="text-sm text-muted-foreground">An empty ground, the tools to build on it, and a chat with the 3D agent.</span>
        </button>
      ) : (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {designs.map((d) => (
            <li key={d.id} className="group relative">
              <button type="button" onClick={() => onOpen(d.id)} className="flex w-full flex-col gap-2 rounded-xl border p-4 text-left transition-colors hover:border-primary/40 hover:bg-accent/40">
                <Box className="size-5 text-primary" />
                <span className="truncate pr-8 font-medium">{d.title}</span>
                <span className="text-xs text-muted-foreground">
                  {d.objects} object{d.objects === 1 ? "" : "s"} · edited {formatDistanceToNow(new Date(d.updatedAt), { addSuffix: true })}
                </span>
              </button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={`Delete ${d.title}`}
                className="absolute top-3 right-3 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                onClick={() => setConfirm(d)}
              >
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      )}

      <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {confirm?.title}?</AlertDialogTitle>
            <AlertDialogDescription>The design, its saved versions and its chat will be deleted. You can&apos;t undo this.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={remove}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
