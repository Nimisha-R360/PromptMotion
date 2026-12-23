import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Bot, Eye, Film, Image as ImageIcon, Loader2, Pencil, Video, Workflow, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { adminApi } from "@/lib/admin-api";
import type { AdminAgent, AdminAgents, AgentModelOption } from "@backend/lib/admin/types";
import { providerName } from "./parts";

/**
 * Admin console · Agents: the agents' flow, from the request through the services to the shared subagents and
 * memory (lib/agent-registry.ts), drawn as nodes joined by arrows (who hands work to whom). Each node shows the model
 * the agent runs on; Edit gives it its own model (a cloud model is checked with a real request before it's saved),
 * or puts it back on its default.
 */

const KIND: Record<AdminAgent["kind"], { label: string; icon: LucideIcon }> = {
  llm: { label: "Language model", icon: Bot },
  vision: { label: "Vision model", icon: Eye },
  image: { label: "Image model", icon: ImageIcon },
  video: { label: "Video model", icon: Video },
  step: { label: "Pipeline step", icon: Workflow },
};

const DEFAULT: Record<AdminAgent["defaultModel"], string> = {
  selected: "the agents' model (API keys tab)",
  aux: "the agents' provider's cheaper model",
  vision: "the cheaper Claude / ChatGPT model",
  media: "the model the project or film picks",
  none: "no model",
};

/** the flow's rows, top to bottom; a row has one or more groups of agents */
const ROWS: { label: string; groups: { id: string; label: string; agents: string[] }[] }[] = [
  { label: "Every request", groups: [{ id: "g-api", label: "API", agents: ["moderator"] }] },
  {
    label: "Services",
    groups: [
      { id: "g-character", label: "Character service", agents: ["character-designer"] },
      { id: "g-video", label: "Slide studio", agents: ["director", "planner", "narrator", "style-bible", "shot-writer", "continuity", "endplay"] },
      { id: "g-film", label: "AI video and pictures", agents: ["improve", "film-director"] },
    ],
  },
  { label: "Shared subagents", groups: [{ id: "g-sub", label: "Subagents (no project logic)", agents: ["image", "video", "animation", "critic"] }] },
  { label: "Memory", groups: [{ id: "g-memory", label: "Memory", agents: ["memory"] }] },
];

/** every request passes moderation before a service gets it (drawn dashed: it isn't a hand-off of work) */
const GUARDED = ["g-character", "g-video", "g-film"];

interface Line {
  key: string;
  d: string;
  from: string;
  to: string;
  dashed: boolean;
}

export function AgentsTab({ refreshKey }: { refreshKey?: number | null }) {
  const [data, setData] = useState<AdminAgents | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<AdminAgent | null>(null);
  const [hover, setHover] = useState<string | null>(null);

  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    adminApi
      .agents()
      .then((d) => {
        if (!alive) return;
        setData(d);
        setError(null);
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [refreshKey, attempt]);

  // ── the arrows: measured from where the nodes are drawn, again whenever the layout changes ──
  const box = useRef<HTMLDivElement>(null);
  const els = useRef(new Map<string, HTMLElement>());
  const [lines, setLines] = useState<Line[]>([]);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const measure = useCallback(() => {
    const root = box.current;
    if (!root || !data) return;
    const o = root.getBoundingClientRect();
    const rect = (id: string) => {
      const el = els.current.get(id);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: r.left - o.left, right: r.right - o.left, top: r.top - o.top, bottom: r.bottom - o.top, cx: r.left - o.left + r.width / 2, cy: r.top - o.top + r.height / 2 };
    };
    const path = (from: string, to: string): string | null => {
      const s = rect(from);
      const t = rect(to);
      if (!s || !t) return null;
      if (t.top >= s.bottom - 2) {
        // downwards: bottom of the one to the top of the other
        const dy = Math.max(18, (t.top - s.bottom) / 2);
        return `M ${s.cx} ${s.bottom} C ${s.cx} ${s.bottom + dy}, ${t.cx} ${t.top - dy}, ${t.cx} ${t.top - 2}`;
      }
      if (s.top >= t.bottom - 2) {
        const dy = Math.max(18, (s.top - t.bottom) / 2);
        return `M ${s.cx} ${s.top} C ${s.cx} ${s.top - dy}, ${t.cx} ${t.bottom + dy}, ${t.cx} ${t.bottom + 2}`;
      }
      // the same line of nodes: an arc over them, so it never crosses a node
      const h = Math.min(30, 12 + Math.abs(t.cx - s.cx) / 14);
      return `M ${s.cx} ${s.top} C ${s.cx} ${s.top - h}, ${t.cx} ${t.top - h}, ${t.cx} ${t.top - 2}`;
    };
    const out: Line[] = [];
    for (const a of data.agents)
      for (const n of a.next) {
        const d = path(a.id, n);
        if (d) out.push({ key: `${a.id}>${n}`, d, from: a.id, to: n, dashed: false });
      }
    for (const g of GUARDED) {
      const d = path("moderator", g);
      if (d) out.push({ key: `moderator>${g}`, d, from: "moderator", to: g, dashed: true });
    }
    setLines(out);
    setSize({ w: root.scrollWidth, h: root.scrollHeight });
  }, [data]);
  useLayoutEffect(() => {
    measure();
    const root = box.current;
    if (!root) return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(root);
    return () => ro.disconnect();
  }, [measure]);

  const ref = (id: string) => (el: HTMLElement | null) => {
    if (el) els.current.set(id, el);
    else els.current.delete(id);
  };

  if (error && !data)
    return (
      <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed py-14 text-center">
        <p className="text-sm text-muted-foreground">{error}</p>
        <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
          Try again
        </Button>
      </div>
    );
  if (!data)
    return (
      <div className="flex items-center gap-2 py-14 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> Loading the agents…
      </div>
    );

  const byId = new Map(data.agents.map((a) => [a.id, a]));
  const lit = (l: Line) => !!hover && (l.from === hover || l.to === hover);
  const chosen = data.agents.filter((a) => a.choice).length;

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        Arrows show who hands work to whom; a dashed arrow: every request is checked by moderation first. An agent without its own model runs on its default. {chosen ? `${chosen} agent${chosen === 1 ? " has" : "s have"} its own model.` : "No agent has its own model yet."}
      </p>
      <div ref={box} className="relative overflow-x-auto rounded-xl border bg-card p-4 sm:p-5">
        <svg className="pointer-events-none absolute top-0 left-0" width={size.w} height={size.h} aria-hidden="true">
          <defs>
            <marker id="agent-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0 L8,4 L0,8 z" className="fill-muted-foreground/60" />
            </marker>
            <marker id="agent-arrow-lit" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0 L8,4 L0,8 z" className="fill-primary" />
            </marker>
          </defs>
          {lines.map((l) => (
            <path
              key={l.key}
              d={l.d}
              fill="none"
              strokeWidth={lit(l) ? 2 : 1.25}
              strokeDasharray={l.dashed ? "4 4" : undefined}
              markerEnd={`url(#${lit(l) ? "agent-arrow-lit" : "agent-arrow"})`}
              className={cn("transition-[stroke,opacity] duration-150", lit(l) ? "stroke-primary" : "stroke-muted-foreground/45", hover && !lit(l) && "opacity-30")}
            />
          ))}
        </svg>
        <div className="relative flex min-w-[880px] flex-col gap-10">
          {ROWS.map((row) => (
            <div key={row.label} className="flex flex-col gap-2">
              <span className="text-xs font-medium text-muted-foreground">{row.label}</span>
              <div className={cn("grid gap-4", row.groups.length > 1 ? "grid-cols-[minmax(0,1fr)_minmax(0,3fr)_minmax(0,1.5fr)]" : "grid-cols-1")}>
                {row.groups.map((g) => (
                  <div key={g.id} ref={ref(g.id)} className="flex flex-col gap-2 rounded-lg border border-dashed bg-muted/20 p-3 pt-2">
                    <span className="text-[11px] text-muted-foreground">{g.label}</span>
                    <div className="flex flex-wrap gap-x-4 gap-y-9 pt-6">
                      {g.agents.map((id) => {
                        const a = byId.get(id);
                        return a ? <AgentNode key={id} agent={a} nodeRef={ref(id)} onEdit={() => setEditing(a)} onHover={setHover} dim={!!hover && hover !== id && !lines.some((l) => lit(l) && (l.from === id || l.to === id))} /> : null;
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
      {editing && (
        <EditAgent
          agent={editing}
          options={data.options}
          onClose={() => setEditing(null)}
          onSaved={(next) => {
            setData(next);
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

function modelLabel(m: { provider: string; model: string }) {
  return m.provider === "local" ? `Local · ${m.model}` : `${providerName(m.provider)} · ${m.model}`;
}

function AgentNode({ agent, nodeRef, onEdit, onHover, dim }: { agent: AdminAgent; nodeRef: (el: HTMLElement | null) => void; onEdit: () => void; onHover: (id: string | null) => void; dim: boolean }) {
  const k = KIND[agent.kind];
  const Icon = agent.service === "film" && agent.kind === "llm" ? Film : k.icon;
  // image / video agents without a choice use the project's or film's pick: only a language or vision agent can be left without a model
  const missing = (agent.kind === "llm" || agent.kind === "vision") && !agent.effective;
  return (
    <div
      ref={nodeRef}
      onMouseEnter={() => onHover(agent.id)}
      onMouseLeave={() => onHover(null)}
      className={cn(
        "flex w-[190px] flex-col gap-1.5 rounded-lg border bg-background p-2.5 shadow-xs transition-opacity duration-150",
        agent.choice && "border-primary/50",
        missing && "border-amber-500/60",
        dim && "opacity-50",
      )}
      title={agent.role}
    >
      <div className="flex items-start gap-2">
        <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm leading-tight font-medium">{agent.name}</p>
          <p className="text-[11px] text-muted-foreground">{k.label}</p>
        </div>
        {agent.kind !== "step" && (
          <Button variant="ghost" size="icon" className="-mt-1 -mr-1 size-7" onClick={onEdit} aria-label={`Edit ${agent.name}'s model`} title="Choose this agent's model">
            <Pencil className="size-3.5" />
          </Button>
        )}
      </div>
      <div className="text-[11px] leading-snug">
        {agent.kind === "step" ? (
          <span className="text-muted-foreground">No model: a step of the pipeline.</span>
        ) : agent.choice ? (
          <span className="flex flex-col">
            <span className="text-primary">Own model</span>
            <span className="truncate" title={modelLabel(agent.choice)}>
              {modelLabel(agent.choice)}
            </span>
          </span>
        ) : (
          <span className="flex flex-col">
            <span className="text-muted-foreground">Default</span>
            <span className={cn("truncate", missing && "text-amber-600 dark:text-amber-400")} title={agent.effective ? modelLabel(agent.effective) : DEFAULT[agent.defaultModel]}>
              {agent.effective ? modelLabel(agent.effective) : agent.kind === "vision" ? "None that can see: edit to choose" : DEFAULT[agent.defaultModel]}
            </span>
          </span>
        )}
      </div>
    </div>
  );
}

function EditAgent({ agent, options, onClose, onSaved }: { agent: AdminAgent; options: AdminAgents["options"]; onClose: () => void; onSaved: (d: AdminAgents) => void }) {
  const list: AgentModelOption[] = agent.kind === "step" ? [] : options[agent.kind];
  const key = (o: { provider: string; modelId?: string; model?: string }) => `${o.provider}|${o.modelId ?? o.model}`;
  const [value, setValue] = useState(agent.choice ? key(agent.choice) : "");
  const [busy, setBusy] = useState<"save" | "reset" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const providers = [...new Set(list.map((o) => o.provider))];
  const picked = list.find((o) => key(o) === value);
  const cloud = !!picked && picked.provider !== "local" && (agent.kind === "llm" || agent.kind === "vision");

  const save = async (body: { provider: string; model: string } | { reset: true }) => {
    setBusy("reset" in body ? "reset" : "save");
    setError(null);
    try {
      const next = await adminApi.setAgentModel(agent.id, body);
      toast.success("reset" in body ? `${agent.name} is back on its default model.` : `${agent.name} now runs on ${modelLabel({ provider: body.provider, model: body.model })}.`);
      onSaved(next);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{agent.name}: model</DialogTitle>
          <DialogDescription>{agent.role}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-muted-foreground">
            Without its own model it runs on {DEFAULT[agent.defaultModel]}
            {agent.effective && !agent.choice ? `, now ${modelLabel(agent.effective)}` : ""}.
          </p>
          <Select value={value} onValueChange={setValue} disabled={!list.length || !!busy}>
            <SelectTrigger className="w-full" aria-label="Model">
              <SelectValue placeholder={list.length ? "Choose a model" : agent.kind === "vision" ? "No Claude or ChatGPT model with an API key: add one first" : "No enabled models: add one under Models"} />
            </SelectTrigger>
            <SelectContent>
              {providers.map((p) => (
                <SelectGroup key={p}>
                  <SelectLabel>{p === "local" ? "On this server" : providerName(p)}</SelectLabel>
                  {list
                    .filter((o) => o.provider === p)
                    .map((o) => (
                      <SelectItem key={key(o)} value={key(o)}>
                        {o.name}
                      </SelectItem>
                    ))}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
          {cloud && <p className="text-xs text-muted-foreground">The model is checked with one small real request before it&apos;s saved.</p>}
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
        </div>
        <DialogFooter className="gap-2 sm:justify-between">
          <Button variant="ghost" disabled={!agent.choice || !!busy} onClick={() => void save({ reset: true })}>
            {busy === "reset" && <Loader2 className="animate-spin" />} Use the default
          </Button>
          <div className="flex gap-2">
            <Button variant="outline" disabled={!!busy} onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={!picked || !!busy || (!!agent.choice && key(agent.choice) === value)} onClick={() => picked && void save({ provider: picked.provider, model: picked.modelId })}>
              {busy === "save" && <Loader2 className="animate-spin" />} {busy === "save" && cloud ? "Checking…" : "Save"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
