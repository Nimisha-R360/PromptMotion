import { useEffect, useRef, useState } from "react";
import { ArrowUp, Loader2, Sparkles, Square } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { studio3dApi } from "@/lib/studio3d-api";
import { cn } from "@/lib/utils";
import type { DesignMessage, Proposal } from "@backend/lib/studio3d/scene-types";
import { useOpenMake } from "./make-context";
import { useEditor, useEditorStore } from "./state";

const STARTERS = [
  "A two-storey glass office building with a parking lot and some trees",
  "A small park with a fountain, benches, lamps and a path",
  "A platform game: collect 10 coins, avoid the red spikes, reach the flag",
  "A haunted house with doors that open and a ghost that chases me",
];
const MAKES: Record<Proposal["make"], string> = { texture: "Make a texture", model: "Make a 3D object", video: "Make a clip", cinematic: "Make a cinematic" };

/** 3D Studio · the chat with the 3D agent. */
export function ChatPanel({ messages, onMessages }: { messages: DesignMessage[]; onMessages: (m: DesignMessage[]) => void }) {
  const store = useEditorStore();
  const objects = useEditor((e) => e.scene.objects);
  const openMake = useOpenMake();
  const [text, setText] = useState("");
  const [sending, setSending] = useState<{ abort: AbortController; message: string } | null>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // braces: scrollIntoView returns a promise in current browsers, and an effect may only return a clean-up
    end.current?.scrollIntoView({ block: "end" });
  }, [messages, sending]);

  const send = async (raw: string) => {
    const message = raw.trim();
    const { design, locked, flush, accept } = store.getState();
    if (!message || sending || locked) return;
    const abort = new AbortController();
    setSending({ abort, message });
    // nobody else changes the scene while the agent does
    store.setState({ locked: true, preview: null });
    try {
      await flush();
      const r = await studio3dApi.chat(design.id, message, abort.signal);
      if (r.design.rev !== store.getState().rev) accept(r.design, true);
      onMessages(r.messages);
      setText("");
    } catch (e) {
      setText(message);
      if ((e as Error).name !== "AbortError") toast.error((e as Error).message);
      else {
        // it may have finished just before it was stopped
        const now = await studio3dApi.get(design.id).catch(() => null);
        if (now && now.design.rev !== store.getState().rev) accept(now.design, true);
      }
    } finally {
      store.setState({ locked: false });
      setSending(null);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto p-3 [scrollbar-width:thin]">
        {!messages.length && !sending && (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-muted-foreground">Describe what to build, or change it by hand. The agent can also add rules, behaviours and scripts.</p>
            {STARTERS.map((s) => (
              <button key={s} type="button" onClick={() => void send(s)} className="rounded-lg border px-3 py-2 text-left text-sm transition-colors hover:border-primary/40 hover:bg-accent">
                {s}
              </button>
            ))}
          </div>
        )}
        <ul className="flex flex-col gap-3">
          {messages.map((m) => (
            <li key={m.id} className={cn("flex flex-col gap-1", m.role === "user" ? "items-end" : "items-start")}>
              <div className={cn("max-w-[92%] rounded-2xl px-3 py-2 text-sm break-words whitespace-pre-wrap", m.role === "user" ? "bg-primary text-primary-foreground" : "bg-muted")}>{m.content}</div>
              {m.role === "assistant" && m.meta && (
                <span className="px-1 text-[11px] text-muted-foreground">
                  {m.meta.applied ? `${m.meta.applied} change${m.meta.applied === 1 ? "" : "s"}${m.meta.version ? ` · v${m.meta.version}` : ""}` : "no changes"}
                </span>
              )}
              {([["fixed", "Checked and put right"], ["faults", "Still to look at"]] as const).map(
                ([k, title]) =>
                  !!m.meta?.[k]?.length && (
                    <details key={k} className="px-1 text-[11px] text-muted-foreground">
                      <summary className="cursor-pointer">
                        {title}: {m.meta[k].length}
                      </summary>
                      <ul className="mt-1 list-disc pl-4">
                        {m.meta[k].map((s, i) => (
                          <li key={i}>{s}</li>
                        ))}
                      </ul>
                    </details>
                  ),
              )}
              {!!m.meta?.skipped?.length && (
                <details className="px-1 text-[11px] text-muted-foreground">
                  <summary className="cursor-pointer">
                    {m.meta.skipped.length} change{m.meta.skipped.length === 1 ? "" : "s"} skipped
                  </summary>
                  <ul className="mt-1 list-disc pl-4">
                    {m.meta.skipped.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                </details>
              )}
              {m.meta?.proposals?.map((p, i) => (
                <button key={i} type="button" onClick={() => openMake(p)} className="flex max-w-[92%] items-start gap-2 rounded-lg border px-3 py-2 text-left text-xs hover:border-primary/40 hover:bg-accent">
                  <Sparkles className="mt-0.5 size-3.5 shrink-0 text-primary" />
                  <span className="min-w-0">
                    <span className="block font-medium">
                      {MAKES[p.make]}
                      {p.target && ` for ${objects.find((o) => o.id === p.target)?.name ?? p.target}`}
                    </span>
                    <span className="line-clamp-2 text-muted-foreground">{p.prompt}</span>
                  </span>
                </button>
              ))}
            </li>
          ))}
          {sending && (
            <>
              <li className="flex justify-end">
                <div className="max-w-[92%] rounded-2xl bg-primary px-3 py-2 text-sm whitespace-pre-wrap text-primary-foreground opacity-70">{sending.message}</div>
              </li>
              <li className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
                <Loader2 className="size-4 animate-spin" /> Building… <Elapsed />
                <Button size="xs" variant="ghost" onClick={() => sending.abort.abort()}>
                  <Square /> Stop
                </Button>
              </li>
            </>
          )}
        </ul>
        <div ref={end} />
      </div>
      <form
        className="flex items-end gap-2 border-t p-2"
        onSubmit={(e) => {
          e.preventDefault();
          void send(text);
        }}
      >
        <Textarea
          aria-label="Message the 3D agent"
          placeholder={objects.length ? "Change something, or add more…" : "What should I build?"}
          value={text}
          maxLength={2000}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send(text);
            }
          }}
          className="max-h-40 min-h-10 resize-none"
          disabled={!!sending}
        />
        <Button type="submit" size="icon" aria-label="Send" disabled={!!sending || !text.trim()}>
          <ArrowUp />
        </Button>
      </form>
    </div>
  );
}

/** Seconds since it appeared. */
function Elapsed() {
  const [s, setS] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setS((v) => v + 1), 1000);
    return () => clearInterval(t);
  }, []);
  return <span className="tabular-nums">{s} s</span>;
}
