import { useState } from "react";
import { CheckCircle2, CircleDashed, KeyRound, Loader2, Server, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { adminApi } from "@/lib/admin-api";
import type { LlmEffort, LlmProvider } from "@/lib/api";
import type { AiModel, ProviderKey } from "@backend/lib/admin/types";
import { Field } from "./limits";
import { Panel, providerName } from "./parts";

/** API keys: which model the agents run on, and each provider's key (stored on the server, never shown again). */
export function KeysTab({
  keys,
  models,
  agent,
  onChange,
}: {
  keys: ProviderKey[];
  models: AiModel[];
  agent: { provider: string; model: string; effort: string | null };
  onChange: () => void;
}) {
  return (
    <div className="flex flex-col gap-5">
      <AgentModel keys={keys} models={models} agent={agent} onChange={onChange} />
      <Panel
        title="Provider API keys"
        description="Keys are checked with a real request before they are saved, kept on the server and never sent back to a browser."
      >
        <ul className="flex flex-col">
          {keys.map((k) => (
            <KeyRow key={k.provider} k={k} agentProvider={agent.provider} onChange={onChange} />
          ))}
        </ul>
      </Panel>
    </div>
  );
}

const EFFORTS: { id: LlmEffort; name: string }[] = [
  { id: "low", name: "Low (fastest)" },
  { id: "medium", name: "Medium" },
  { id: "high", name: "High (most thorough)" },
];

function AgentModel({ keys, models, agent, onChange }: { keys: ProviderKey[]; models: AiModel[]; agent: { provider: string; model: string; effort: string | null }; onChange: () => void }) {
  const [provider, setProvider] = useState(agent.provider);
  const [model, setModel] = useState(agent.model);
  const [effort, setEffort] = useState<string>(agent.effort ?? "");
  const [saving, setSaving] = useState(false);
  // the saved choice changed (after a switch, or a refresh): show it
  const sig = `${agent.provider}|${agent.model}|${agent.effort ?? ""}`;
  const [seen, setSeen] = useState(sig);
  if (seen !== sig) {
    setSeen(sig);
    setProvider(agent.provider);
    setModel(agent.model);
    setEffort(agent.effort ?? "");
  }

  const choices = models.filter((m) => m.kind === "llm" && m.enabled && m.provider === provider);
  const hasKey = provider === "local" || keys.some((k) => k.provider === provider && k.hasKey);
  const changed = provider !== agent.provider || (provider !== "local" && model !== agent.model) || effort !== (agent.effort ?? "");
  const valid = provider === "local" || (!!model && choices.some((m) => m.modelId === model));

  const save = async () => {
    setSaving(true);
    try {
      await adminApi.setAgent({ provider: provider as LlmProvider, ...(provider !== "local" ? { model } : {}), ...(effort ? { effort: effort as LlmEffort } : {}) });
      toast.success(provider === "local" ? "The agents now run on the local model" : `The agents now run on ${choices.find((m) => m.modelId === model)?.name ?? model}`);
      onChange();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Panel title="Agents' model" description="The model every agent call uses: the director, the slide designer, the voiceover writer. Cloud models are tested before the switch.">
      <form
        className="grid gap-4 px-4 py-4 md:grid-cols-[1fr_1.4fr_1fr_auto] md:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field label="Provider">
          <Select
            value={provider}
            onValueChange={(v) => {
              setProvider(v);
              setModel(models.find((m) => m.kind === "llm" && m.enabled && m.provider === v)?.modelId ?? "");
            }}
          >
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {["local", "anthropic", "openai", "groq"].map((p) => (
                <SelectItem key={p} value={p}>
                  {p === "local" ? "Local model (free)" : providerName(p)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label="Model">
          {provider === "local" ? (
            <Input disabled value="The model running on this server" />
          ) : (
            <Select value={model} onValueChange={setModel} disabled={!choices.length}>
              <SelectTrigger className="w-full">
                <SelectValue placeholder={choices.length ? "Choose a model" : "No enabled models: add one under Models"} />
              </SelectTrigger>
              <SelectContent>
                {choices.map((m) => (
                  <SelectItem key={m.id} value={m.modelId}>
                    {m.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </Field>
        <Field label="Effort">
          <Select value={effort || "auto"} onValueChange={(v) => setEffort(v === "auto" ? "" : v)} disabled={provider === "local"}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {!agent.effort && <SelectItem value="auto">Default</SelectItem>}
              {EFFORTS.map((e) => (
                <SelectItem key={e.id} value={e.id}>
                  {e.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Button type="submit" disabled={!changed || !valid || !hasKey || saving}>
          {saving && <Loader2 className="animate-spin" />} {saving ? "Testing…" : "Switch"}
        </Button>
        {!hasKey && <p className="text-xs text-amber-600 md:col-span-4 dark:text-amber-400">Add a {providerName(provider)} API key below first.</p>}
      </form>
    </Panel>
  );
}

function KeyRow({ k, agentProvider, onChange }: { k: ProviderKey; agentProvider: string; onChange: () => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const save = async (apiKey: string) => {
    setSaving(true);
    try {
      await adminApi.saveKey(k.provider, apiKey);
      toast.success(apiKey ? `${k.name} key saved${k.kind === "llm" ? " (checked with a test request)" : ""}` : `${k.name} key removed`);
      setEditing(false);
      setValue("");
      onChange();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const status = k.fromEnv ? (
    <span className="flex items-center gap-1 text-xs text-muted-foreground">
      <Server className="size-3.5" /> From the server&apos;s environment
    </span>
  ) : k.hasKey ? (
    <span className="flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
      <CheckCircle2 className="size-3.5" /> Key saved
    </span>
  ) : (
    <span className="flex items-center gap-1 text-xs text-muted-foreground">
      <CircleDashed className="size-3.5" /> No key
    </span>
  );

  return (
    <li className="flex flex-col gap-3 border-b px-4 py-3.5 last:border-0">
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted text-muted-foreground">
          <KeyRound className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
            {k.name}
            <Badge variant="outline" className="h-5 px-1.5 text-[10px] font-normal">
              {k.kind === "llm" ? "Language models" : "Image & video"}
            </Badge>
            {agentProvider === k.provider && (
              <Badge variant="secondary" className="h-5 gap-1 px-1.5 text-[10px]">
                <ShieldCheck className="size-3" /> In use by the agents
              </Badge>
            )}
          </p>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-3">
            {status}
            {!k.connected && <span className="text-xs text-muted-foreground">One key for every image and video model. Kept for when the generator is connected.</span>}
          </div>
        </div>
        {!editing && (
          <div className="flex items-center gap-1.5">
            <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
              {k.hasKey && !k.fromEnv ? "Replace key" : "Add key"}
            </Button>
            {k.hasKey && !k.fromEnv && (
              <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => setConfirmRemove(true)} disabled={saving}>
                Remove
              </Button>
            )}
          </div>
        )}
      </div>
      {editing && (
        <form
          className={cn("flex flex-wrap items-center gap-2 sm:pl-12")}
          onSubmit={(e) => {
            e.preventDefault();
            if (value.trim()) void save(value.trim());
          }}
        >
          <Input
            type="password"
            autoComplete="off"
            autoFocus
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={`Paste the ${k.name} API key`}
            className="min-w-60 flex-1 font-mono"
            aria-label={`${k.name} API key`}
          />
          <Button type="submit" disabled={!value.trim() || saving}>
            {saving && <Loader2 className="animate-spin" />} {saving ? (k.kind === "llm" ? "Checking…" : "Saving…") : "Save key"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setEditing(false);
              setValue("");
            }}
          >
            Cancel
          </Button>
        </form>
      )}
      <AlertDialog open={confirmRemove} onOpenChange={setConfirmRemove}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove the {k.name} key?</AlertDialogTitle>
            <AlertDialogDescription>
              {k.kind === "llm" ? "Models from this provider can't be used until a new key is added." : "It is deleted from the server."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void save("")}>
              Remove key
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}
