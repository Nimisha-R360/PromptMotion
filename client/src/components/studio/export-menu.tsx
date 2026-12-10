import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, Clapperboard, Download, Film, Globe, Loader2, Play, Square } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { api, mp4DownloadUrl, type Mp4Job } from "@/lib/api";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { Project } from "@backend/lib/types";

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

/**
 * Header Export button: the video or the web page as one HTML file, approved slides only or a draft; or the video as
 * one MP4 (slides and AI film shots, with voiceovers, narration and the clips' own sound), recorded on the server.
 */
export function ExportMenu({ project }: { project: Project }) {
  const designed = project.slides.filter((s) => s.spec).length;
  const approved = project.slides.filter((s) => s.status === "approved").length;
  const base = `/api/projects/${project.id}`;
  const mp4 = useMp4(project.id);
  const job = mp4.job;
  const running = job?.status === "running";
  const pct = job && job.total ? Math.floor((job.done / job.total) * 100) : 0;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" disabled={!designed}>
          {running ? <Loader2 className="animate-spin" /> : <Download />} {running ? `MP4 ${pct}%` : "Export"} <ChevronDown className="opacity-70" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuLabel className="text-xs text-muted-foreground">MP4 video</DropdownMenuLabel>
        {running ? (
          <>
            <DropdownMenuItem disabled>
              <Loader2 className="animate-spin" /> Recording{job.total ? ` · ${pct}%` : "…"}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void mp4.stop()}>
              <Square /> Stop recording
            </DropdownMenuItem>
          </>
        ) : (
          <>
            {job?.status === "done" && (
              <DropdownMenuItem asChild>
                <a href={mp4DownloadUrl(project.id)} download>
                  <Download /> Download MP4{job.seconds ? ` (${clock(job.seconds)}${job.bytes ? `, ${(job.bytes / 1024 / 1024).toFixed(1)} MB` : ""})` : ""}
                </a>
              </DropdownMenuItem>
            )}
            <DropdownMenuItem disabled={!approved} onSelect={() => void mp4.start(false)}>
              <Film /> Record approved slides ({approved}) · .mp4
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void mp4.start(true)}>
              <Film /> Record the draft ({designed}) · .mp4
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs text-muted-foreground">Video</DropdownMenuLabel>
        <DropdownMenuItem asChild disabled={!approved}>
          <a href={`${base}/export`} download>
            <Download /> Approved slides ({approved}) · .html
          </a>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <a href={`${base}/export?draft=1`} download>
            <Clapperboard /> Draft, with slides in review ({designed})
          </a>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <a href={`${base}/preview?scope=all`} target="_blank" rel="noreferrer">
            <Play /> Open the video in a new tab
          </a>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs text-muted-foreground">Web page</DropdownMenuLabel>
        <DropdownMenuItem asChild disabled={!approved}>
          <a href={`${base}/export?format=web`} download>
            <Globe /> Approved slides ({approved}) · .html
          </a>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <a href={`${base}/export?format=web&draft=1`} download>
            <Globe /> Draft, with slides in review ({designed})
          </a>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <a href={`${base}/preview?scope=all&format=web`} target="_blank" rel="noreferrer">
            <Play /> Open the web page in a new tab
          </a>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** the project's MP4 recording: started here, followed every two seconds while it runs */
function useMp4(projectId: string) {
  const [job, setJob] = useState<Mp4Job | null>(null);
  const was = useRef<Mp4Job["status"] | null>(null);
  useEffect(() => {
    api.mp4Job(projectId).then(
      (r) => setJob(r.job),
      () => {},
    );
  }, [projectId]);
  const running = job?.status === "running";
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => {
      api.mp4Job(projectId).then(
        (r) => setJob(r.job),
        () => {},
      );
    }, 2000);
    return () => clearInterval(t);
  }, [running, projectId]);
  // it finished: say so (once)
  useEffect(() => {
    const prev = was.current;
    was.current = job?.status ?? null;
    if (prev !== "running" || !job || job.status === "running") return;
    if (job.status === "done") toast.success(`MP4 ready${job.seconds ? ` (${clock(job.seconds)})` : ""}: download it from Export.`, { description: job.warnings.slice(0, 3).join(" ") || undefined, duration: 10_000 });
    else toast.error(`MP4 not made: ${job.error ?? "the recording failed"}`);
  }, [job]);
  const start = useCallback(
    async (draft: boolean) => {
      try {
        setJob((await api.startMp4(projectId, draft)).job);
        toast.info("Recording the MP4 on the server: it takes a few minutes. You can keep working.");
      } catch (e) {
        toast.error((e as Error).message);
      }
    },
    [projectId],
  );
  const stop = useCallback(async () => {
    await api.stopMp4(projectId).catch(() => {});
    setJob((await api.mp4Job(projectId).catch(() => ({ job: null }))).job);
  }, [projectId]);
  return { job, start, stop };
}
