import { useEffect, useState } from "react";
import { CircleAlertIcon, CircleCheckIcon, LightbulbIcon, LoaderCircleIcon } from "lucide-react";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import type { BusyState } from "@/hooks/use-studio";
import { PHASE_LABEL } from "./model-status";

type Status = "running" | "error" | undefined;

function StatusIcon({ status }: { status?: Status }) {
  if (status === "running") return <LoaderCircleIcon className="animate-spin" />;
  return status === "error" ? <CircleAlertIcon /> : <CircleCheckIcon />;
}

const arg = (args: unknown, key: string) => (args && typeof args === "object" ? (args as Record<string, unknown>)[key] : undefined);
const slide = (args: unknown) => {
  const n = arg(args, "slide");
  return typeof n === "number" || typeof n === "string" ? ` ${n}` : "";
};

/** Director tool → readable step ("Designing slide 2" while running, "Designed slide 2" when done). */
function toolTitle(name: string, args: unknown, running: boolean) {
  const v = (doing: string, done: string) => (running ? doing : done);
  switch (name) {
    case "plan_outline":
      return v("Planning the outline", "Planned the outline");
    case "approve_step":
      return v("Approving", "Approved");
    case "design_slide":
      return `${v("Designing", "Designed")} slide${slide(args)}`;
    case "edit_text":
      return `${v("Editing", "Edited")} the text on slide${slide(args)}`;
    case "apply_component": {
      const effect = arg(args, "effect");
      return `${v("Applying", "Applied")} ${typeof effect === "string" ? `“${effect}”` : "an effect"} on slide${slide(args)}`;
    }
    case "place_media":
      return `${v("Placing", "Placed")} your media${slide(args) ? ` on slide${slide(args)}` : ""}`;
    case "change_theme": {
      const theme = arg(args, "theme");
      return `${v("Changing", "Changed")} the theme${typeof theme === "string" ? ` to ${theme}` : ""}`;
    }
    case "split_slide":
      return `${v("Splitting", "Split")} slide${slide(args)}`;
    case "delete_slide": {
      const list = arg(args, "slides");
      const nums = Array.isArray(list) ? list.join(" and ") : "";
      return `${v("Removing", "Removed")} slide${Array.isArray(list) && list.length > 1 ? "s" : ""}${nums ? ` ${nums}` : ""}`;
    }
    case "move_slide":
      return `${v("Moving", "Moved")} slide${slide(args)}`;
    case "swap_slides": {
      const list = arg(args, "slides");
      return `${v("Swapping", "Swapped")} slides${Array.isArray(list) ? ` ${list.join(" and ")}` : ""}`;
    }
    case "answer_question":
      return v("Answering", "Answered");
    case "ask_user":
      return v("Asking you a question", "Asked you a question");
    case "fallback":
      return v("Using the rule-based designer", "Used the rule-based designer");
    default:
      return name.replace(/_/g, " ");
  }
}

function Step({ title, status, description }: { title: string; status?: Status; description?: string }) {
  return (
    <TraceLine status={status}>
      <TraceIcon>
        <StatusIcon status={status} />
      </TraceIcon>
      <TraceTitle>{title}</TraceTitle>
      {description && <TraceDescription>{description}</TraceDescription>}
    </TraceLine>
  );
}

function useElapsed(since: number) {
  const [now, setNow] = useState(since);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const t = setInterval(tick, 1000);
    tick();
    return () => clearInterval(t);
  }, [since]);
  return `${Math.max(0, Math.round((now - since) / 1000))}s`;
}

/** While the agent works: every tool it called this turn (done) and the current one (running), open by default. */
export function LiveChainOfThought({ busy }: { busy: BusyState }) {
  const [open, setOpen] = useState<boolean>();
  const elapsed = useElapsed(busy.startedAt);
  const steps = busy.steps ?? [];
  const phase = busy.phase ? (PHASE_LABEL[busy.phase] ?? busy.phase) : "Working";

  return (
    <Trace>
      <TraceCollapsible open={open ?? true} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger>
          <TraceLine status="running">
            <TraceIcon>
              <StatusIcon status="running" />
            </TraceIcon>
            <TraceTitle>{phase}</TraceTitle>
            <TraceDescription>{elapsed}</TraceDescription>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <Trace role="status" aria-live="polite">
            {steps.map((s, i) => (
              <Step key={i} title={toolTitle(s.name, s.args, false)} />
            ))}
            <Step status="running" title={busy.status} />
          </Trace>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

/** Under an agent reply: its reasoning ("thought") and the tools it ran, collapsed. */
export function MessageChainOfThought({ reasoning, tools }: { reasoning: string; tools: string[] }) {
  const steps = tools.length;
  return (
    <Trace className="mt-1.5">
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <Step title={steps ? `Worked in ${steps} step${steps > 1 ? "s" : ""}` : "Thought"} />
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <Trace>
            {reasoning && (
              <div className="flex gap-2 text-sm text-muted-foreground">
                <LightbulbIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <p className="italic">{reasoning}</p>
              </div>
            )}
            {tools.map((t, i) => (
              <Step key={i} title={toolTitle(t, undefined, false)} />
            ))}
          </Trace>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}
