import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParam } from "@/hooks/use-search-param";
import { toast } from "sonner";
import { api, type JobInfo, streamProject } from "@/lib/api";
import type { OutputMode, Project, SlideTextPatch } from "@backend/lib/types";
import type { StartOptions } from "@backend/lib/start-options";
import type { VoiceSettings } from "@backend/lib/voice/voices";
import { DEFAULT_MEDIA_MODELS, type MediaModels } from "@backend/lib/media-models";

export interface BusyState {
  kind: "outline" | "slide" | "upload" | "create" | "agent" | "voice";
  /** tool the Director agent is currently running */
  tool?: string;
  /** every tool the agent has called so far this turn, in order (chain of thought in the chat) */
  steps?: { name: string; args: unknown }[];
  index?: number;
  status: string;
  /** model phase reported by the server: planning, designing, redesigning, validating… */
  phase?: string;
  tokens: number;
  startedAt: number;
}

/**
 * A message that describes a whole new video (e.g. "A 6-slide explainer video about …" or a "Slide 1: … Slide 2: …" brief)
 * — sent inside an open project it must start a new project, not become feedback for the slide in view.
 */
const NEW_VIDEO_RE = /\b(video|presentation|deck|explainer|slideshow)\s+(about|on|for|explaining)\b/i;
export const isNewVideoRequest = (t: string) => t.length >= 100 && (NEW_VIDEO_RE.test(t) || (t.match(/\bslide\s*\d+\s*:/gi)?.length ?? 0) >= 2);

type TimelineOp = Parameters<typeof api.timeline>[1];
/** a timeline edit as the history keeps it (a removal keeps the token that puts the slide back) */
type TimelineStep =
  | { op: "move"; index: number; to: number }
  | { op: "duplicate"; index: number }
  | { op: "delete"; index: number; token: string }
  /** a slide added with the timeline's + (`token` once undone: redo puts it back as it was) */
  | { op: "add"; index: number; token?: string };
const HISTORY_MAX = 50;
/** the slides' identity and order: the timeline history only applies to the slides it left */
const slidesSig = (p: Project) => p.slides.map((s) => s.id).join(",");
const describeStep = (s: TimelineStep) =>
  s.op === "move" ? `move slide ${s.index + 1} to position ${s.to + 1}` : s.op === "duplicate" ? `duplicate slide ${s.index + 1}` : s.op === "add" ? `add slide ${s.index + 1}` : `remove slide ${s.index + 1}`;

export function useStudio() {
  const [projectId, setProjectId] = useSearchParam("p");
  const [project, setProject] = useState<Project | null>(null);
  const [busy, setBusy] = useState<BusyState | null>(null);
  const [previewIndex, setPreviewIndex] = useState(0);
  const [scope, setScope] = useState<"slide" | "all">("slide");
  /** output chosen in the chat before a project exists (applied when the video is created) */
  const [pendingOutput, setPendingOutput] = useState<OutputMode>("slides");
  /** image / video models chosen before a project exists (applied when the video is created) */
  const [pendingModels, setPendingModels] = useState<MediaModels>(DEFAULT_MEDIA_MODELS);
  const abortRef = useRef<AbortController | null>(null);
  /** project whose job this tab started (Stop cancels it on the server) */
  const runningRef = useRef<string | null>(null);
  /** bumped to abandon an older followJob loop (another project opened, a new run started) */
  const followRef = useRef(0);

  /**
   * Follow a job that runs on the server without a live stream — after a dropped connection, a reload, or Stop —
   * showing its status, then reload the project once it is no longer running. Returns the job's final status.
   */
  const followJob = useCallback(async (id: string, kind: BusyState["kind"], status?: string): Promise<JobInfo["status"] | null> => {
    const mine = ++followRef.current;
    let last: JobInfo | null = null;
    for (let i = 0; i < 1800 && followRef.current === mine; i++) {
      const job = await api
        .job(id)
        .then((r) => r.job)
        .catch(() => undefined); // offline for a moment: keep waiting
      if (job === null || (job && job.status !== "running")) {
        last = job;
        break;
      }
      if (job) setBusy((b) => ({ kind: b?.kind ?? kind, index: b?.index, tokens: 0, startedAt: b?.startedAt ?? Date.parse(job.startedAt), status: status ?? job.label ?? "Working…" }));
      await new Promise((r) => setTimeout(r, 2000));
    }
    if (followRef.current !== mine) return null;
    try {
      setProject(await api.project(id));
    } catch {
      /* the next action reloads it */
    }
    setBusy(null);
    return last?.status ?? null;
  }, []);

  // load project from URL
  useEffect(() => {
    if (!projectId || project?.id === projectId) return;
    let cancelled = false;
    api
      .project(projectId)
      .then((p) => {
        if (cancelled) return;
        setProject(p);
        setPreviewIndex(p.currentIndex);
        setScope(p.stage === "complete" ? "all" : "slide");
        // work still running on the server (page reloaded mid-design): show it and pick up the result
        api
          .job(p.id)
          .then(({ job }) => {
            if (!cancelled && job?.status === "running") void followJob(p.id, job.kind === "slide" ? "slide" : job.kind === "voice" ? "voice" : job.kind === "outline" ? "outline" : "agent");
          })
          .catch(() => {});
      })
      .catch((e) => {
        toast.error(e.message);
        setProjectId(null);
      })
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  // opening / leaving a project adds a history entry, so the browser Back button returns to where you were
  const openProject = useCallback((id: string | null) => setProjectId(id, { push: true }), [setProjectId]);

  const run = useCallback(
    async (state: Omit<BusyState, "tokens" | "startedAt">, url: string, body: unknown) => {
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      followRef.current++;
      runningRef.current = (body as { projectId?: string })?.projectId ?? null;
      setBusy({ ...state, tokens: 0, startedAt: Date.now() });
      try {
        const p = await streamProject(
          url,
          body,
          {
            onStatus: (status, phase) => setBusy((b) => (b ? { ...b, status, phase } : b)),
            onProgress: (tokens) => setBusy((b) => (b ? { ...b, tokens } : b)),
            onTool: (tool, args) => setBusy((b) => (b ? { ...b, tool, steps: [...(b.steps ?? []), { name: tool, args }] } : b)),
          },
          ac.signal,
        );
        setProject(p);
        return p;
      } catch (e) {
        if ((e as Error).name === "AbortError") return null; // Stop (cancel() follows the job) or a newer run
        const id = (body as { projectId?: string })?.projectId;
        // the stream dropped but the job keeps running on the server: keep showing it and pick up the result
        const job = id ? await api.job(id).then((r) => r.job).catch(() => null) : null;
        if (id && job?.status === "running") {
          toast.info("Connection interrupted — still working on the server…");
          await followJob(id, state.kind);
          return null;
        }
        toast.error((e as Error).message);
        // refresh to show any partial state
        if (id) api.project(id).then(setProject).catch(() => {});
        return null;
      } finally {
        if (abortRef.current === ac) runningRef.current = null;
        setBusy((b) => (abortRef.current === ac ? null : b));
      }
    },
    [followJob],
  );

  const runOutline = useCallback(
    (p: Project, feedback?: string) =>
      run({ kind: "outline", status: "Planning your video…", phase: feedback ? "revising" : "planning" }, `/api/projects/${p.id}/outline`, { feedback, projectId: p.id }),
    [run],
  );

  const generate = useCallback(
    async (p: Project, index: number, feedback?: string) => {
      setPreviewIndex(index);
      setScope("slide");
      return run(
        { kind: "slide", index, status: `Designing slide ${index + 1}…`, phase: feedback ? "redesigning" : "designing" },
        `/api/projects/${p.id}/slides/${index}/generate`,
        { feedback, projectId: p.id },
      );
    },
    [run],
  );

  /** One chat turn handled by the Director agent (Strands): it picks and runs the tools, then waits for the user. */
  const runAgent = useCallback(
    async (p: Project, message: string, slide: number, record = true, media?: string[]) => {
      const res = await run(
        { kind: "agent", status: media?.length ? "Placing your media…" : "Understanding your request…", phase: "thinking" },
        `/api/projects/${p.id}/agent`,
        { message, slide, record, projectId: p.id, ...(media?.length ? { media } : {}) },
      );
      if (res) {
        setPreviewIndex(res.currentIndex);
        setScope("slide");
      }
      return res;
    },
    [run],
  );

  const start = useCallback(
    async (prompt: string, options?: StartOptions) => {
      setBusy({ kind: "create", status: "Creating project…", tokens: 0, startedAt: Date.now() });
      try {
        let p = await api.create(prompt, options);
        // the Slides / Image / Video choice made before the project existed
        if (pendingOutput !== "slides") p = await api.patch(p.id, { output: pendingOutput });
        // … and the image / video models picked then
        if (pendingModels.image !== DEFAULT_MEDIA_MODELS.image || pendingModels.video !== DEFAULT_MEDIA_MODELS.video) p = await api.patch(p.id, { mediaModels: pendingModels });
        setProject(p);
        setProjectId(p.id, { push: true });
        setBusy(null);
        // the agent reads the request and plans the outline (the prompt is already in the chat)
        await runAgent(p, prompt, 0, false);
      } catch (e) {
        toast.error((e as Error).message);
        setBusy(null);
      }
    },
    [setProjectId, runAgent, pendingOutput, pendingModels],
  );

  const upload = useCallback(
    async (files: File[], instructions?: string) => {
      setBusy({ kind: "upload", status: `Reading ${files.length > 1 ? `${files.length} files` : files[0].name}…`, tokens: 0, startedAt: Date.now() });
      try {
        const p = await api.upload(files, instructions);
        setProject(p);
        setPreviewIndex(0);
        setProjectId(p.id, { push: true });
        setBusy(null);
        // images / clips sent with a request: the agent plans the video around them and writes the text from the request
        if (p.mode === "prompt" && p.stage === "outline" && instructions) await runAgent(p, instructions, 0, false, p.media.map((m) => m.ref));
      } catch (e) {
        toast.error((e as Error).message);
      } finally {
        setBusy(null);
      }
    },
    [setProjectId, runAgent],
  );

  const approveOutline = useCallback(async () => {
    if (!project) return;
    try {
      const p = await api.approveOutline(project.id);
      setProject(p);
      await generate(p, 0);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [project, generate]);

  const approveSlide = useCallback(
    async (index: number) => {
      if (!project) return;
      try {
        const p = await api.approveSlide(project.id, index);
        setProject(p);
        const next = p.slides.find((s) => s.status !== "approved");
        if (!next) {
          setScope("all");
          toast.success("Video complete — every slide approved");
          return;
        }
        // an AI shot isn't designed: its picture / clip is made in its AI shot panel
        if (!next.spec && !next.brief.film) await generate(p, next.index);
        else setPreviewIndex(next.index);
      } catch (e) {
        toast.error((e as Error).message);
      }
    },
    [project, generate],
  );

  const redesign = useCallback((index: number, feedback: string) => project && generate(project, index, feedback || "Try a noticeably different design."), [project, generate]);

  /** Generate an image or video clip for a slide (image / video agents) and lay the slide out around it; `prompt` optional. */
  const generateMedia = useCallback(
    async (index: number, kind: "image" | "video", prompt?: string) => {
      if (!project) return null;
      setPreviewIndex(index);
      setScope("slide");
      return run(
        { kind: "slide", index, status: `Generating ${kind === "video" ? "a video clip" : "an image"} for slide ${index + 1}…`, phase: "generating" },
        `/api/projects/${project.id}/slides/${index}/clip`,
        { prompt, kind, projectId: project.id },
      );
    },
    [project, run],
  );

  /** What each slide is made of (the chat's Slides / Image / Video selector): saved on the project, or kept until it exists. */
  const output: OutputMode = project?.output ?? pendingOutput;
  /** the image / video model for generated slides (the chat's model picker): saved on the project, or kept until it exists */
  const mediaModels: MediaModels = project?.mediaModels ?? pendingModels;
  const setMediaModel = useCallback(
    async <K extends keyof MediaModels>(kind: K, model: MediaModels[K]) => {
      if (!project) return setPendingModels((m) => ({ ...m, [kind]: model }));
      try {
        setProject(await api.patch(project.id, { mediaModels: { [kind]: model } }));
      } catch (e) {
        toast.error((e as Error).message);
      }
    },
    [project],
  );
  const setOutput = useCallback(
    async (mode: OutputMode) => {
      if (!project) return setPendingOutput(mode);
      try {
        setProject(await api.patch(project.id, { output: mode }));
      } catch (e) {
        toast.error((e as Error).message);
      }
    },
    [project],
  );

  /** Chat input dispatcher: meaning depends on the workflow stage. `media`: images / video clips attached to the message. */
  const send = useCallback(
    async (text: string, media: File[] = []) => {
      const t = text.trim();
      if (media.length) {
        // a whole new video described with the files → a new project built around them (not this project's slide)
        if (!project || isNewVideoRequest(t)) {
          if (project) toast.info("That looks like a new video request: starting a new project with your files.");
          return upload(media, t || undefined);
        }
        setBusy({ kind: "upload", status: `Uploading ${media.length > 1 ? `${media.length} files` : media[0].name}…`, tokens: 0, startedAt: Date.now() });
        let refs: string[];
        try {
          const res = await api.attachMedia(project.id, media);
          refs = res.refs;
          setProject(res.project);
        } catch (e) {
          toast.error((e as Error).message);
          setBusy(null);
          return;
        }
        setBusy(null);
        return runAgent(project, t || `Use the attached ${media.length > 1 ? "files" : "file"} on slide ${previewIndex + 1}`, previewIndex, true, refs);
      }
      if (!t) return;
      if (!project) return start(t);
      if (isNewVideoRequest(t)) {
        toast.info("That looks like a new video request: starting a new project for it.");
        return start(t);
      }
      // a chat message never approves (only the Approve buttons do): everything is handled by the Director agent
      return runAgent(project, t, previewIndex);
    },
    [project, start, upload, runAgent, previewIndex],
  );

  const applyComponent = useCallback(
    /** `layout`: also switch the slide's layout (a chart on a slide with numbers makes it a chart slide) */
    async (slot: string, componentId: string, layout?: string) => {
      if (!project) return;
      const slide = project.slides[previewIndex];
      if (!slide?.spec) {
        toast.error("Design this slide first, then apply components to it.");
        return;
      }
      try {
        const p = await api.patchSlide(project.id, previewIndex, { animations: { [slot]: componentId }, ...(layout ? { layout } : {}) });
        setProject(p);
        setScope("slide");
        toast.success(`Applied to slide ${previewIndex + 1} · ${slot}${layout === "chart" ? " (now a chart slide)" : ""}`);
      } catch (e) {
        toast.error((e as Error).message);
      }
    },
    [project, previewIndex],
  );

  /** Take a library component off the current slide: the effect (and for a scene, the layout) it replaced comes back. */
  const removeComponent = useCallback(
    async (componentId: string, name?: string) => {
      if (!project?.slides[previewIndex]?.spec) return;
      try {
        setProject(await api.patchSlide(project.id, previewIndex, { removeComponent: componentId }));
        setScope("slide");
        toast.success(`Removed ${name ?? "it"} from slide ${previewIndex + 1}`);
      } catch (e) {
        toast.error((e as Error).message);
      }
    },
    [project, previewIndex],
  );

  /** Library → Cards: draw an Onda card on the current slide (null removes it). No model call. */
  const applyCard = useCallback(
    async (card: string | null, name?: string) => {
      if (!project?.slides[previewIndex]?.spec) {
        toast.error("Design this slide first, then add a card to it.");
        return;
      }
      try {
        setProject(await api.patchSlide(project.id, previewIndex, { card }));
        setScope("slide");
        toast.success(card ? `Added the ${name ?? "card"} to slide ${previewIndex + 1}` : `Removed the card from slide ${previewIndex + 1}`);
      } catch (e) {
        toast.error((e as Error).message);
      }
    },
    [project, previewIndex],
  );

  const setSlideStyle = useCallback(
    async (style: string) => {
      if (!project?.slides[previewIndex]?.spec) return;
      try {
        setProject(await api.patchSlide(project.id, previewIndex, { style }));
        setScope("slide");
      } catch (e) {
        toast.error((e as Error).message);
      }
    },
    [project, previewIndex],
  );

  /** Click-to-edit: save the words typed in the text editor (no model call). Returns true when saved. */
  const editSlideText = useCallback(
    async (index: number, text: SlideTextPatch) => {
      if (!project?.slides[index]?.spec) return false;
      try {
        setProject(await api.patchSlide(project.id, index, { text }));
        toast.success(`Slide ${index + 1} text saved`);
        return true;
      } catch (e) {
        toast.error((e as Error).message);
        return false;
      }
    },
    [project],
  );

  /** Timeline: trim a slide's length (seconds, 3–20). No model call. */
  const setSlideDuration = useCallback(
    async (index: number, duration: number) => {
      if (!project?.slides[index]?.spec) return;
      try {
        setProject(await api.patchSlide(project.id, index, { duration }));
      } catch (e) {
        toast.error((e as Error).message);
      }
    },
    [project],
  );

  /**
   * Undo / redo of timeline edits (move, duplicate, remove). The history belongs to the slides as they are after the
   * last timeline edit: once the slides change some other way (the AI adds, removes or reorders slides), it is dropped.
   */
  const [timelineHistory, setTimelineHistory] = useState<{ projectId: string; sig: string; undo: TimelineStep[]; redo: TimelineStep[] } | null>(null);
  const liveHistory = project && timelineHistory && timelineHistory.projectId === project.id && timelineHistory.sig === slidesSig(project) ? timelineHistory : null;
  const historyBusy = useRef(false);

  /** run one timeline edit on the server; the selection follows the edited slide */
  const runTimeline = useCallback(async (projectId: string, edit: TimelineOp) => {
    const { restoreToken, ...p } = await api.timeline(projectId, edit);
    setProject(p);
    const at = edit.op === "move" ? edit.to : edit.op === "duplicate" ? edit.index + 1 : edit.op === "restore" ? edit.index : edit.op === "add" ? edit.after + 1 : Math.min(edit.index, p.slides.length - 1);
    setPreviewIndex(Math.max(0, Math.min(at, p.slides.length - 1)));
    return { p, restoreToken };
  }, []);

  /** step back (`undo`) or forward (`redo`) through the timeline history */
  const travel = useCallback(
    async (dir: "undo" | "redo") => {
      const h = liveHistory;
      const step = h?.[dir].at(-1);
      if (!project || !h || !step || historyBusy.current) return;
      historyBusy.current = true;
      try {
        let edit: TimelineOp;
        if (step.op === "move") edit = dir === "undo" ? { op: "move", index: step.to, to: step.index } : { op: "move", index: step.index, to: step.to };
        else if (step.op === "duplicate") edit = dir === "undo" ? { op: "delete", index: step.index + 1 } : { op: "duplicate", index: step.index };
        else if (step.op === "add") {
          if (dir === "redo" && !step.token) return;
          edit = dir === "undo" ? { op: "delete", index: step.index } : { op: "restore", index: step.index, token: step.token! };
        } else edit = dir === "undo" ? { op: "restore", index: step.index, token: step.token } : { op: "delete", index: step.index };
        const { p, restoreToken } = await runTimeline(project.id, edit);
        // redoing a removal keeps the new copy on the server for the next undo
        const moved: TimelineStep = (step.op === "delete" || step.op === "add") && restoreToken ? { ...step, token: restoreToken } : step;
        const other = dir === "undo" ? "redo" : "undo";
        setTimelineHistory({ projectId: p.id, sig: slidesSig(p), [dir]: h[dir].slice(0, -1), [other]: [...h[other], moved] } as typeof h);
        toast.success(`${dir === "undo" ? "Undid" : "Redid"}: ${describeStep(step)}`);
      } catch (e) {
        // the slides changed under the history (or the removed slide is gone): start over
        setTimelineHistory(null);
        toast.error((e as Error).message);
      } finally {
        historyBusy.current = false;
      }
    },
    [project, liveHistory, runTimeline],
  );
  const undoRef = useRef(() => {});
  useEffect(() => {
    undoRef.current = () => void travel("undo");
  }, [travel]);

  /** Timeline: move a slide to position `to`, duplicate it, or remove it (each can be undone). */
  const editTimeline = useCallback(
    async (edit: { op: "move"; index: number; to: number } | { op: "duplicate" | "delete"; index: number }) => {
      if (!project) return;
      try {
        const { p, restoreToken } = await runTimeline(project.id, edit);
        const step: TimelineStep | null = edit.op === "delete" ? (restoreToken ? { op: "delete", index: edit.index, token: restoreToken } : null) : edit.op === "move" ? edit : { op: "duplicate", index: edit.index };
        setTimelineHistory(step ? { projectId: p.id, sig: slidesSig(p), undo: [...(liveHistory?.undo ?? []), step].slice(-HISTORY_MAX), redo: [] } : null);
        const undo = step ? { action: { label: "Undo", onClick: () => undoRef.current() } } : undefined;
        if (edit.op === "duplicate") toast.success(`Duplicated slide ${edit.index + 1}`, undo);
        if (edit.op === "delete") toast.success(`Removed slide ${edit.index + 1}`, undo);
      } catch (e) {
        toast.error((e as Error).message);
      }
    },
    [project, liveHistory, runTimeline],
  );

  /**
   * Timeline +: add a slide after `after` and design it with the usual slide generation (status, Stop, review card in the
   * chat). From the user's description, or without one the next slide of the story. Undo removes it.
   */
  const addSlide = useCallback(
    async (after: number, prompt?: string) => {
      if (!project) return;
      let p: Project;
      try {
        p = (await runTimeline(project.id, { op: "add", after, ...(prompt ? { prompt } : {}) })).p;
      } catch (e) {
        toast.error((e as Error).message);
        return;
      }
      const index = after + 1;
      setTimelineHistory({ projectId: p.id, sig: slidesSig(p), undo: [...(liveHistory?.undo ?? []), { op: "add" as const, index }].slice(-HISTORY_MAX), redo: [] });
      await generate(p, index);
    },
    [project, liveHistory, runTimeline, generate],
  );

  /** Timeline: add an AI shot (picture / clip) as a new slide after `after` — opens it; its panel makes the media */
  const addAiShot = useCallback(
    async (after: number, description: string) => {
      if (!project) return;
      try {
        const p = await api.addAiShot(project.id, after, description);
        setProject(p);
        setPreviewIndex(Math.min(after + 1, p.slides.length - 1));
        setScope("slide");
      } catch (e) {
        toast.error((e as Error).message);
      }
    },
    [project],
  );

  /** reload the project (after an AI shot's picture / clip was made or chosen) */
  const reloadProject = useCallback(async () => {
    if (!project) return;
    try {
      setProject(await api.project(project.id));
    } catch {
      /* the next action reloads it */
    }
  }, [project]);

  const setTheme = useCallback(
    async (theme: string) => {
      if (!project) return;
      try {
        setProject(await api.patch(project.id, { theme }));
      } catch (e) {
        toast.error((e as Error).message);
      }
    },
    [project],
  );

  /**
   * Voiceover: write (when missing, or `rewrite`) and record slide `index`'s narration, or every designed slide's when
   * `index` is left out. Runs the local voice model on the server; progress shows like a slide design.
   */
  const makeVoiceover = useCallback(
    (index?: number, rewrite = false) => {
      if (!project) return Promise.resolve(null);
      const what = index == null ? "every slide" : `slide ${index + 1}`;
      return run(
        { kind: "voice", index, status: rewrite ? `Rewriting the voiceover for ${what}…` : `Making the voiceover for ${what}…`, phase: "narrating" },
        `/api/projects/${project.id}/voice`,
        { index, rewrite, projectId: project.id },
      );
    },
    [project, run],
  );

  /** Put a free stock video behind slide `index` (found with `query`), or `shuffle` to the next one. */
  const findBackdrop = useCallback(
    (index: number, opts: { query?: string; shuffle?: boolean }) => {
      if (!project) return Promise.resolve(null);
      return run(
        { kind: "slide", index, status: opts.shuffle ? `Finding another background video for slide ${index + 1}…` : `Finding a background video for slide ${index + 1}…`, phase: "designing" },
        `/api/projects/${project.id}/slides/${index}/backdrop`,
        { ...opts, projectId: project.id },
      );
    },
    [project, run],
  );

  /** Upload your own video and play it behind slide `index`. */
  const uploadBackdrop = useCallback(
    async (index: number, file: File, duration?: number) => {
      if (!project) return;
      try {
        setProject(await api.uploadBackdrop(project.id, index, file, duration));
        toast.success(`Your video now plays behind slide ${index + 1}`);
      } catch (e) {
        toast.error((e as Error).message);
      }
    },
    [project],
  );

  /** Take the background video off slide `index`. */
  const removeBackdrop = useCallback(
    async (index: number) => {
      if (!project) return;
      try {
        setProject(await api.removeBackdrop(project.id, index));
      } catch (e) {
        toast.error((e as Error).message);
      }
    },
    [project],
  );

  /**
   * Voiceover settings. Switching it on records every designed slide right away; so does another free voice or speed.
   * Another ElevenLabs voice or speed costs credits: the slides show they're out of date, and "Make or update every
   * slide's voiceover" records them.
   */
  const setVoiceover = useCallback(
    async (patch: Partial<VoiceSettings>) => {
      if (!project) return;
      try {
        const p = await api.patch(project.id, { voiceover: patch });
        setProject(p);
        const other = patch.voice !== undefined || patch.speed !== undefined || patch.engine !== undefined;
        const changed = patch.on || (p.voiceover.on && other && p.voiceover.engine === "local");
        if (p.voiceover.on && other && p.voiceover.engine === "elevenlabs" && p.slides.some((s) => s.spec?.voice))
          toast.info("Recordings made with another voice or speed are now out of date. Record them again in the Voice panel (ElevenLabs uses a few credits a slide).");
        if (changed && p.slides.some((s) => s.spec)) await makeVoiceover();
      } catch (e) {
        toast.error((e as Error).message);
      }
    },
    [project, makeVoiceover],
  );

  /** Save the narration typed for slide `index` and, with voiceover on, record it again. Returns true when saved. */
  const editNarration = useCallback(
    async (index: number, narration: string) => {
      if (!project?.slides[index]?.spec) return false;
      try {
        const p = await api.patchSlide(project.id, index, { text: { narration } });
        setProject(p);
        if (p.voiceover.on && narration.trim()) await makeVoiceover(index);
        return true;
      } catch (e) {
        toast.error((e as Error).message);
        return false;
      }
    },
    [project, makeVoiceover],
  );

  /** Stop: close this tab's stream and cancel the job on the server, then wait for it to wind down and reload. */
  const cancel = useCallback(() => {
    const id = runningRef.current;
    abortRef.current?.abort();
    abortRef.current = null;
    runningRef.current = null;
    if (!id) return;
    setBusy((b) => (b ? { ...b, status: "Stopping…" } : b));
    api
      .cancelJob(id)
      .then(() => followJob(id, "agent", "Stopping…"))
      .then((status) => {
        if (status === "cancelled") toast.info("Stopped. Nothing from that step was saved.");
      })
      .catch((e) => toast.error((e as Error).message));
  }, [followJob]);

  // the URL is the source of truth for which project is open
  const visible = projectId ? project : null;
  return {
    project: visible,
    loading: !!projectId && project?.id !== projectId && !busy,
    busy,
    previewIndex,
    setPreviewIndex,
    scope,
    setScope,
    openProject,
    start,
    upload,
    runOutline: (feedback?: string) => project && runOutline(project, feedback),
    approveOutline,
    generate: (index: number, feedback?: string) => project && generate(project, index, feedback),
    approveSlide,
    redesign,
    generateMedia,
    output,
    setOutput,
    mediaModels,
    setMediaModel,
    send,
    applyComponent,
    removeComponent,
    applyCard,
    makeVoiceover,
    setVoiceover,
    editNarration,
    findBackdrop,
    uploadBackdrop,
    removeBackdrop,
    setSlideStyle,
    editSlideText,
    setSlideDuration,
    editTimeline,
    addSlide,
    addAiShot,
    reloadProject,
    canUndo: !!liveHistory?.undo.length,
    canRedo: !!liveHistory?.redo.length,
    undo: () => travel("undo"),
    redo: () => travel("redo"),
    setTheme,
    cancel,
  };
}

export type Studio = ReturnType<typeof useStudio>;
