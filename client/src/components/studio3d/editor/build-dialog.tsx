import { useEffect, useState } from "react";
import { formatDistanceToNow } from "date-fns";
import { Box, Copy, Download, ExternalLink, Film, FolderArchive, Globe, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { studio3dApi } from "@/lib/studio3d-api";
import type { Build, VideoJob } from "@backend/lib/studio3d/scene-types";
import { Choice } from "./fields";
import { useEditor, useEditorStore } from "./state";

/** 3D Studio · Build: the finished scene as a link, a web build, a 3D file or a video. */
export function BuildDialog({ onClose }: { onClose: () => void }) {
  const store = useEditorStore();
  const { id, title } = useEditor((e) => e.design);
  const [build, setBuild] = useState<Build | null | undefined>(undefined);
  const [job, setJob] = useState<VideoJob | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [seconds, setSeconds] = useState("20");
  const [height, setHeight] = useState("1080");
  const link = build && `${window.location.origin}/play/${build.token}`;

  useEffect(() => {
    let alive = true;
    Promise.all([studio3dApi.build(id), studio3dApi.video(id)])
      .then(([b, v]) => {
        if (!alive) return;
        setBuild(b);
        setJob(v);
      })
      .catch((e: Error) => alive && (toast.error(e.message), setBuild(null)));
    return () => {
      alive = false;
    };
  }, [id]);
  const running = job?.status === "running";
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void studio3dApi.video(id).then(setJob, () => undefined), 2000);
    return () => clearInterval(t);
  }, [running, id]);

  /** everything here is made from the saved scene, so it is saved first */
  const act = async (what: string, run: () => Promise<void>) => {
    setBusy(what);
    try {
      await store.getState().flush();
      await run();
    } catch (e) {
      toast.error((e as Error).message);
    }
    setBusy(null);
  };
  const spin = (what: string) => busy === what && <Loader2 className="animate-spin" />;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Build</DialogTitle>
          <DialogDescription>Share the finished scene, or take it with you.</DialogDescription>
        </DialogHeader>

        <Part icon={Globe} title="Play link" about="Anyone with the link can play it in the browser. Changes show after you update it.">
          {build === undefined ? (
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          ) : build && link ? (
            <>
              <div className="flex items-center gap-1">
                <input readOnly aria-label="Play link" value={link} onFocus={(e) => e.target.select()} className="h-8 min-w-0 flex-1 rounded-md border bg-muted/40 px-2 text-xs outline-none" />
                <Button size="icon-sm" variant="outline" aria-label="Copy the link" onClick={() => void navigator.clipboard.writeText(link).then(() => toast.success("Link copied"), () => toast.error("Copy it from the field."))}>
                  <Copy />
                </Button>
                <Button size="icon-sm" variant="outline" asChild>
                  <a href={link} target="_blank" rel="noreferrer" aria-label="Open it">
                    <ExternalLink />
                  </a>
                </Button>
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" disabled={!!busy} onClick={() => void act("publish", async () => (setBuild(await studio3dApi.publish(id)), void toast.success("The link shows the scene as it is now")))}>
                  {spin("publish")} Update
                </Button>
                <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void act("offline", async () => (await studio3dApi.unpublish(id), setBuild(null)))}>
                  {spin("offline")} Take offline
                </Button>
                <span className="text-xs text-muted-foreground">Published {formatDistanceToNow(new Date(build.publishedAt), { addSuffix: true })}</span>
              </div>
            </>
          ) : (
            <Button size="sm" className="self-start" disabled={!!busy} onClick={() => void act("publish", async () => setBuild(await studio3dApi.publish(id)))}>
              {spin("publish")} Publish
            </Button>
          )}
        </Part>

        <Part icon={FolderArchive} title="Web build" about="A .zip with everything in it. It runs on any web host, without Prompt Motion.">
          <Button
            size="sm"
            variant="outline"
            className="self-start"
            disabled={!!busy}
            onClick={() =>
              void act("zip", async () => {
                const { blob, name } = await studio3dApi.zip(id);
                (await import("./export-glb")).saveFile(blob, name);
              })
            }
          >
            {busy === "zip" ? spin("zip") : <Download />} Download .zip
          </Button>
        </Part>

        <Part icon={Box} title="3D file" about="The objects as one .glb, for Blender and other 3D tools. Without scripts, particles and sounds.">
          <Button
            size="sm"
            variant="outline"
            className="self-start"
            disabled={!!busy}
            onClick={() =>
              void act("glb", async () => {
                const nodes = store.getState().view?.nodes();
                if (!nodes?.size) throw new Error("There is nothing in the scene yet.");
                const { exportGlb, saveFile } = await import("./export-glb");
                saveFile(await exportGlb(nodes), `${title.replace(/[^\p{L}\p{N} _-]+/gu, "").trim() || "scene"}.glb`);
              })
            }
          >
            {busy === "glb" ? spin("glb") : <Download />} Download .glb
          </Button>
        </Part>

        <Part icon={Film} title="Walkthrough video" about="An .mp4 that goes from camera to camera in the scene. Without cameras it goes once around everything.">
          {running ? (
            <div className="flex items-center gap-3">
              <Progress value={job.progress * 100} className="flex-1" />
              <span className="text-xs text-muted-foreground tabular-nums">{Math.round(job.progress * 100)}%</span>
              <Button size="sm" variant="ghost" onClick={() => void studio3dApi.stopVideo(id).then(() => studio3dApi.video(id)).then(setJob, (e: Error) => toast.error(e.message))}>
                Stop
              </Button>
            </div>
          ) : (
            <>
              {job?.status === "failed" && <p className="text-xs text-destructive">{job.error ?? "The video couldn't be made."}</p>}
              <div className="grid grid-cols-2 gap-3">
                <Choice label="Length" value={seconds} options={["10", "20", "30", "60"].map((v) => ({ value: v, label: `${v} seconds` }))} onChange={setSeconds} />
                <Choice label="Size" value={height} options={["720", "1080"].map((v) => ({ value: v, label: `${v}p` }))} onChange={setHeight} />
              </div>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void act("video", async () => setJob(await studio3dApi.startVideo(id, Number(seconds), Number(height))))}>
                  {spin("video")} {job?.url ? "Make a new one" : "Make the video"}
                </Button>
                {job?.url && (
                  <Button size="sm" variant="outline" asChild>
                    <a href={`${job.url}?download`}>
                      <Download /> Download the last one
                    </a>
                  </Button>
                )}
              </div>
            </>
          )}
        </Part>
      </DialogContent>
    </Dialog>
  );
}

function Part({ icon: I, title, about, children }: { icon: typeof Box; title: string; about: string; children: React.ReactNode }) {
  return (
    <section className="flex gap-3 border-t pt-4">
      <I className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div>
          <h3 className="text-sm font-medium">{title}</h3>
          <p className="text-xs text-muted-foreground">{about}</p>
        </div>
        {children}
      </div>
    </section>
  );
}
