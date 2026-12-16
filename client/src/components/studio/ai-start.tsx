import { useEffect, useRef, useState } from "react";
import { ArrowRight, Image as ImageIcon, Loader2, Video } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useEntrance } from "@/components/auth/motion";
import { EXAMPLES } from "@/components/films/film-chat";
import { AiOptions, NO_PICKS, aiChoices, aiCost, type AiPicks } from "@/components/films/ai-options";
import { ImprovePrompt } from "@/components/films/improve-prompt";
import { AiList, AiSide } from "@/components/home/ai-work";
import type { AiChoices } from "@/lib/films-api";
import type { FilmKind } from "@backend/lib/film/types";

const WORDS: Record<FilmKind, { title: string; intro: string; describe: string; hint: string; plan: string }> = {
  image: {
    title: "New picture",
    intro: "Posts, banners and product shots. The AI writes what each picture shows; you check it, change anything in plain words, and approve before anything is spent.",
    describe: "Describe your picture",
    hint: "Pick a size and a style, or leave them on Auto and the AI decides from your words.",
    plan: "Plan my picture",
  },
  film: {
    title: "New AI video",
    intro: "A short video with characters, voices and real motion. The AI writes the characters, places and shots; you approve each step, and every button shows its cost first.",
    describe: "Describe your AI video",
    hint: "Pick a length, a shape and a style, or leave them on Auto and the AI decides from your words.",
    plan: "Plan my AI video",
  },
};

/**
 * The Studio's start screen when Image or Video is picked (Slides keeps the studio's own start screen): the box with its
 * options, the kie.ai balance and the steps beside it, examples, and the team's pictures or AI videos.
 * Planning creates the picture set or AI video and opens its chat.
 */
export function AiStart({
  kind,
  switcher,
  tools,
  focusAt,
  onStart,
  onOpen,
}: {
  kind: FilmKind;
  /** Slides · Image · Video */
  switcher: React.ReactNode;
  /** model status and the ⋯ menu (as on the slides start screen) */
  tools?: React.ReactNode;
  /** "New" → Image or Video: the box takes the focus */
  focusAt?: number;
  onStart: (kind: FilmKind, idea: string, choices: AiChoices) => Promise<void>;
  onOpen: (id: string) => void;
}) {
  const [prompt, setPrompt] = useState("");
  const [picks, setPicks] = useState<AiPicks>(NO_PICKS);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useEntrance(rootRef, [kind]);
  useEffect(() => {
    if (focusAt) inputRef.current?.focus();
  }, [focusAt]);

  const words = WORDS[kind];
  const Icon = kind === "image" ? ImageIcon : Video;
  const canSubmit = !busy && prompt.trim().length >= 3;
  const submit = () => {
    if (!canSubmit) return;
    setBusy(true);
    onStart(kind, prompt.trim(), aiChoices(kind, picks)).catch((e) => {
      toast.error((e as Error).message);
      setBusy(false);
    });
  };

  return (
    <ScrollArea className="h-full">
      <div ref={rootRef} className="mx-auto flex w-full max-w-7xl flex-col gap-8 px-4 py-8 sm:px-8 sm:py-10">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex min-w-0 flex-col items-start gap-4">
            {switcher}
            <div>
              <h1 className="text-[28px] leading-tight font-medium">{words.title}</h1>
              <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{words.intro}</p>
            </div>
          </div>
          {tools}
        </div>

        <div className="grid gap-6 md:grid-cols-5">
          <div className="flex flex-col gap-4 rounded-2xl border bg-card p-5 sm:p-6 md:col-span-3">
            <label htmlFor="landing-prompt" className="text-[15px] font-medium">
              {words.describe}
            </label>
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap gap-2" role="group" aria-label="Options (optional)">
                <AiOptions kind={kind} value={picks} onChange={setPicks} disabled={busy} />
              </div>
              <span className="text-xs text-muted-foreground">{words.hint}</span>
            </div>
            <Textarea
              ref={inputRef}
              id="landing-prompt"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
              }}
              placeholder={`e.g. ${EXAMPLES[kind][0]}`}
              className="min-h-28 resize-none text-sm md:flex-1"
              disabled={busy}
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 text-xs leading-snug text-muted-foreground">Nothing is spent until you approve · {aiCost(kind, picks)}</span>
              <div className="flex items-center gap-1">
                <ImprovePrompt
                  kind={kind}
                  text={prompt}
                  choices={aiChoices(kind, picks)}
                  onText={(t) => {
                    setPrompt(t);
                    inputRef.current?.focus();
                  }}
                  disabled={busy}
                />
                <Button size="lg" className="px-4" onClick={submit} disabled={!canSubmit} title="Ctrl/⌘ + Enter">
                  {busy && <Loader2 className="animate-spin" />} {words.plan}
                  {!busy && <ArrowRight />}
                </Button>
              </div>
            </div>
          </div>
          <div className="md:col-span-2">
            <AiSide kind={kind} />
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">Try an example</span>
          <div className="grid gap-3 sm:grid-cols-3">
            {EXAMPLES[kind].map((text) => (
              <button
                key={text}
                onClick={() => {
                  setPrompt(text);
                  inputRef.current?.focus();
                }}
                disabled={busy}
                className="flex flex-col gap-2 rounded-xl border bg-card p-4 text-left text-[13px] leading-5 text-muted-foreground transition-colors duration-150 hover:border-foreground/20 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60"
              >
                <Icon className="size-4" />
                {text}
              </button>
            ))}
          </div>
        </div>

        <AiList key={kind} kind={kind} onOpen={onOpen} wide />
      </div>
    </ScrollArea>
  );
}
