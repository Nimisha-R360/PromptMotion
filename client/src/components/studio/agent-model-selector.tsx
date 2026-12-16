import { Fragment, useEffect, useState } from "react";
import { ChevronDownIcon, KeyRound, Loader2 } from "lucide-react";
import { toast } from "sonner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { InputGroupButton } from "@/components/ui/input-group";
import { api, type LlmEffort, type LlmProvider, type LlmSettings, type LlmSettingsPatch } from "@/lib/api";
import { ModelSettingsDialog } from "./model-settings";

/** Providers the agents can run on. Cloud models are validated server-side on save. */
const PROVIDERS: { id: LlmProvider; name: string; models: { id: string; name: string }[] }[] = [
  { id: "local", name: "Local (llama.cpp)", models: [] },
  {
    id: "anthropic",
    name: "Anthropic",
    models: [
      { id: "claude-opus-5-5", name: "Claude Opus 5.5" },
      { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
      { id: "claude-haiku-5-5", name: "Claude Haiku 5.5" },
    ],
  },
  {
    id: "openai",
    name: "OpenAI",
    models: [
      { id: "gpt-5.5", name: "GPT-5.5" },
      { id: "gpt-5.4", name: "GPT-5.4" },
      { id: "gpt-5.4-mini", name: "GPT-5.4 mini" },
    ],
  },
  {
    id: "groq",
    name: "Groq",
    models: [
      { id: "openai/gpt-oss-120b", name: "GPT-OSS 120B" },
      { id: "llama-3.3-70b-versatile", name: "Llama 3.3 70B" },
    ],
  },
];

const savedModel = (s: LlmSettings | null, p: LlmProvider) =>
  !s ? "" : p === "anthropic" ? s.anthropicModel : p === "openai" ? s.openaiModel : p === "groq" ? s.groqModel : "";
const hasKey = (s: LlmSettings | null, p: LlmProvider) =>
  p === "local" || (!!s && (p === "anthropic" ? s.hasAnthropicKey : p === "openai" ? s.hasOpenaiKey : s.hasGroqKey));
const modelPatch = (p: LlmProvider, model: string): LlmSettingsPatch =>
  p === "anthropic" ? { provider: p, anthropicModel: model } : p === "openai" ? { provider: p, openaiModel: model } : p === "groq" ? { provider: p, groqModel: model } : { provider: p };
const label = (p: LlmProvider, m: string) => PROVIDERS.find((x) => x.id === p)?.models.find((x) => x.id === m)?.name ?? m;

/** Agent chat box: the model the Director and designer agents run on (dropdown in the input group's bottom bar). */
export function AgentModelSelector({
  provider,
  model,
  disabled,
  onChanged,
}: {
  provider: LlmProvider;
  /** model reported by the status endpoint (null while the local model is offline) */
  model: string | null;
  disabled?: boolean;
  onChanged?: () => void;
}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settings, setSettings] = useState<LlmSettings | null>(null);
  const [saving, setSaving] = useState(false);

  const currentModel = model ?? savedModel(settings, provider);
  const value = `${provider}:${provider === "local" ? "local" : currentModel}`;
  const currentName = provider === "local" ? currentModel || "Local model" : label(provider, currentModel) || "Model";

  const choose = async (v: string) => {
    const i = v.indexOf(":");
    const p = v.slice(0, i) as LlmProvider;
    const m = v.slice(i + 1);
    if (v === value) return;
    if (!hasKey(settings, p)) {
      toast.info(`Add your ${PROVIDERS.find((x) => x.id === p)?.name} API key to use ${label(p, m)}.`);
      setSettingsOpen(true);
      return;
    }
    setSaving(true);
    try {
      await api.saveLlmSettings(modelPatch(p, m));
      toast.success(`Agents now use ${p === "local" ? "the local model" : label(p, m)}`);
      onChanged?.();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <DropdownMenu
        onOpenChange={(open) => {
          if (open) api.llmSettings().then(setSettings).catch((e) => toast.error(`Could not load model settings: ${e.message}`));
        }}
      >
        <DropdownMenuTrigger asChild>
          <InputGroupButton size="sm" variant="outline" aria-label={`Model: ${currentName}`} className="ml-auto max-w-[60%]" disabled={disabled || saving}>
            {saving && <Loader2 className="animate-spin" />}
            <span className="truncate">{currentName}</span>
            <ChevronDownIcon />
          </InputGroupButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-56">
          <DropdownMenuRadioGroup value={value} onValueChange={(v) => void choose(v)}>
            {PROVIDERS.map((p, index) => {
              const saved = savedModel(settings, p.id);
              const items =
                p.id === "local"
                  ? [{ id: "local", name: provider === "local" && model ? model : "Local model" }]
                  : [...(saved && !p.models.some((x) => x.id === saved) ? [{ id: saved, name: saved }] : []), ...p.models];
              return (
                <Fragment key={p.id}>
                  {index > 0 && <DropdownMenuSeparator />}
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>
                      {p.name}
                      {!hasKey(settings, p.id) && <span className="font-normal text-muted-foreground"> · API key needed</span>}
                    </DropdownMenuLabel>
                    {items.map((item) => (
                      <DropdownMenuRadioItem key={item.id} value={`${p.id}:${item.id}`}>
                        {item.name}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuGroup>
                </Fragment>
              );
            })}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setSettingsOpen(true)}>
            <KeyRound /> Manage API keys…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ModelSettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} onSaved={onChanged} />
    </>
  );
}

const EFFORTS: { id: LlmEffort; name: string; hint: string }[] = [
  { id: "low", name: "Low", hint: "Fastest answers" },
  { id: "medium", name: "Medium", hint: "More thought, a little slower" },
  { id: "high", name: "High", hint: "Most thorough, slowest" },
];

/**
 * Agent chat box: how hard the cloud model thinks before answering (Claude's effort, OpenAI / Groq reasoning effort).
 * The local model has no such setting. Not chosen yet: Claude answers with low effort, the others with their default.
 */
export function AgentEffortSelector({ provider, disabled }: { provider: LlmProvider; disabled?: boolean }) {
  const [effort, setEffort] = useState<LlmEffort | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    api
      .llmSettings()
      .then((s) => setEffort(s.effort))
      .catch(() => {});
  }, [provider]);
  const local = provider === "local";
  const current = effort ?? (provider === "anthropic" ? "low" : null);
  const currentName = EFFORTS.find((e) => e.id === current)?.name ?? "Auto";

  const choose = async (v: string) => {
    const next = v as LlmEffort;
    if (next === effort) return;
    setSaving(true);
    try {
      const s = await api.saveLlmSettings({ effort: next });
      setEffort(s.effort);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <InputGroupButton
          size="sm"
          variant="outline"
          aria-label={`Effort: ${local ? "not available on the local model" : currentName}`}
          title={local ? "The local model has no effort setting" : "How hard the model thinks before answering"}
          disabled={disabled || saving || local}
        >
          {saving && <Loader2 className="animate-spin" />}
          <span className="text-muted-foreground">Effort</span>
          {local ? "—" : currentName}
          <ChevronDownIcon />
        </InputGroupButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-48">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Effort</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={current ?? ""} onValueChange={(v) => void choose(v)}>
            {EFFORTS.map((e) => (
              <DropdownMenuRadioItem key={e.id} value={e.id}>
                <span className="flex flex-col">
                  {e.name}
                  <span className="text-[11px] text-muted-foreground">{e.hint}</span>
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
