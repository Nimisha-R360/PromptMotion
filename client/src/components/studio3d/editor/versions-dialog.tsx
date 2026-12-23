import { useEffect, useState } from "react";
import { formatDistanceToNow } from "date-fns";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { studio3dApi } from "@/lib/studio3d-api";
import type { DesignVersion } from "@backend/lib/studio3d/scene-types";
import { useEditor, useEditorStore } from "./state";

/** 3D Studio · the design's versions: keep the scene as it is now under a name, or go back to an earlier one. */
export function VersionsDialog({ onClose }: { onClose: () => void }) {
  const store = useEditorStore();
  const { id, version } = useEditor((e) => e.design);
  const [list, setList] = useState<DesignVersion[] | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<number | "save" | null>(null);

  useEffect(() => {
    let alive = true;
    studio3dApi
      .versions(id)
      .then((v) => alive && setList(v))
      .catch((e: Error) => alive && (toast.error(e.message), setList([])));
    return () => {
      alive = false;
    };
  }, [id, version]);

  const act = async (what: number | "save", run: () => Promise<void>) => {
    setBusy(what);
    try {
      await run();
    } catch (e) {
      toast.error((e as Error).message);
    }
    setBusy(null);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Versions</DialogTitle>
          <DialogDescription>Your work is saved as you go. A version keeps the scene as it is, so you can come back to it. The chat makes one with every change.</DialogDescription>
        </DialogHeader>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void act("save", async () => {
              await store.getState().saveVersion(name.trim());
              setName("");
              toast.success("Version saved");
            });
          }}
        >
          <Input aria-label="Name of the version" placeholder="Name (optional)" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
          <Button type="submit" disabled={busy !== null}>
            {busy === "save" && <Loader2 className="animate-spin" />} Save version
          </Button>
        </form>
        <ul className="-mx-1 flex max-h-80 flex-col overflow-y-auto px-1">
          {!list && <Loader2 className="mx-auto my-4 size-4 animate-spin text-muted-foreground" />}
          {list?.map((v) => (
            <li key={v.version} className="flex items-center gap-3 border-b py-2 last:border-0">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">{v.note || "Saved"}</p>
                <p className="text-xs text-muted-foreground">
                  v{v.version} · {v.objects} object{v.objects === 1 ? "" : "s"} · {formatDistanceToNow(new Date(v.createdAt), { addSuffix: true })}
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() =>
                  void act(v.version, async () => {
                    await store.getState().flush();
                    store.getState().accept(await studio3dApi.restore(id, v.version, store.getState().rev), true);
                    toast.success(`Back to v${v.version}. Undo brings your last scene back.`);
                    onClose();
                  })
                }
              >
                {busy === v.version && <Loader2 className="animate-spin" />} Restore
              </Button>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
