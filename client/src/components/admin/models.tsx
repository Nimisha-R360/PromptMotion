import { useMemo, useState } from "react";
import { Boxes, Loader2, MoreHorizontal, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { adminApi } from "@/lib/admin-api";
import { DEFAULT_MEDIA_MODELS } from "@backend/lib/media-models";
import { LLM_PROVIDER_IDS, type AiModel, type ModelKind } from "@backend/lib/admin/types";
import { Field, Segmented } from "./limits";
import { providerName, Switch } from "./parts";

const KINDS: { id: ModelKind; label: string; hint: string }[] = [
  { id: "llm", label: "Language", hint: "The models the agents (director, designer, voiceover writer) can run on. Prices set here are used to cost usage." },
  { id: "image", label: "Image", hint: "Offered in the studio when slides get a generated image. Turned-off models are hidden from the pickers." },
  { id: "video", label: "Video", hint: "Offered in the studio when slides get a generated video clip. Turned-off models are hidden from the pickers." },
];

/** The model catalog: what the studio offers and the agents may call, editable without a deploy. */
export function ModelsTab({ models, agent, onChange }: { models: AiModel[]; agent: { provider: string; model: string }; onChange: () => void }) {
  const [kind, setKind] = useState<ModelKind>("llm");
  const [query, setQuery] = useState("");
  const [dialog, setDialog] = useState<{ editing: AiModel | null } | null>(null);
  const [removing, setRemoving] = useState<AiModel | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const q = query.trim().toLowerCase();
  const list = models.filter((m) => m.kind === kind && (!q || `${m.name} ${m.modelId} ${m.provider}`.toLowerCase().includes(q)));
  const inUse = (m: AiModel) =>
    m.kind === "llm" ? agent.provider === m.provider && agent.model === m.modelId : DEFAULT_MEDIA_MODELS[m.kind] === m.modelId;

  const toggle = async (m: AiModel, enabled: boolean) => {
    setBusy(m.id);
    try {
      await adminApi.updateModel(m.id, { enabled });
      toast.success(`${m.name} ${enabled ? "turned on" : "turned off"}`);
      onChange();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const remove = async () => {
    const m = removing;
    setRemoving(null);
    if (!m) return;
    setBusy(m.id);
    try {
      await adminApi.deleteModel(m.id);
      toast.success(`${m.name} removed`);
      onChange();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const info = KINDS.find((k) => k.id === kind)!;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="tablist" aria-label="Model type" className="flex rounded-lg bg-muted p-0.5 text-sm">
          {KINDS.map((k) => {
            const n = models.filter((m) => m.kind === k.id).length;
            return (
              <button
                key={k.id}
                role="tab"
                aria-selected={kind === k.id}
                onClick={() => setKind(k.id)}
                className={cn("flex items-center gap-1.5 rounded-md px-3 py-1.5 transition-colors", kind === k.id ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:text-foreground")}
              >
                {k.label}
                <span className="text-xs text-muted-foreground tabular-nums">{n}</span>
              </button>
            );
          })}
        </div>
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <div className="relative flex-1 sm:w-60 sm:flex-none">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input aria-label="Search models" placeholder="Search models" value={query} onChange={(e) => setQuery(e.target.value)} className="h-9 pl-8" />
            {query && (
              <button aria-label="Clear search" onClick={() => setQuery("")} className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                <X className="size-4" />
              </button>
            )}
          </div>
          <Button onClick={() => setDialog({ editing: null })}>
            <Plus /> Add model
          </Button>
        </div>
      </div>
      <p className="text-sm text-muted-foreground">{info.hint}</p>

      {!list.length ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed py-14 text-center">
          <Boxes className="size-6 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">{q ? `No ${info.label.toLowerCase()} models match “${query}”.` : `No ${info.label.toLowerCase()} models yet.`}</p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                <th className="px-4 py-2.5 font-normal">Model</th>
                <th className="px-4 py-2.5 font-normal">Provider</th>
                {kind === "llm" && <th className="px-4 py-2.5 font-normal">Price per 1M tokens</th>}
                <th className="px-4 py-2.5 font-normal">On</th>
                <th className="w-12 px-2 py-2.5">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.map((m) => {
                const used = inUse(m);
                return (
                  <tr key={m.id} className={cn("border-b last:border-0 hover:bg-muted/40", !m.enabled && "text-muted-foreground")}>
                    <td className="px-4 py-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{m.name}</span>
                        {used && (
                          <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">
                            {m.kind === "llm" ? "Agents use this" : "Default"}
                          </Badge>
                        )}
                      </div>
                      <code className="font-mono text-xs text-muted-foreground">{m.modelId}</code>
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">{providerName(m.provider)}</td>
                    {kind === "llm" && (
                      <td className="px-4 py-2.5 whitespace-nowrap tabular-nums">
                        {m.inputPrice != null && m.outputPrice != null ? (
                          <span>
                            ${m.inputPrice} in · {m.cachedPrice != null ? `$${m.cachedPrice} cached · ` : ""}${m.outputPrice} out
                          </span>
                        ) : (
                          <button type="button" onClick={() => setDialog({ editing: m })} className="text-xs text-amber-600 underline-offset-2 hover:underline dark:text-amber-400">
                            Not priced: cost is estimated. Set price
                          </button>
                        )}
                      </td>
                    )}
                    <td className="px-4 py-2.5">
                      <span className="flex items-center gap-2">
                        <Switch checked={m.enabled} onChange={(v) => void toggle(m, v)} disabled={busy === m.id || (used && m.enabled)} label={m.enabled ? `Turn ${m.name} off` : `Turn ${m.name} on`} />
                        {busy === m.id && <Loader2 className="size-3.5 animate-spin" />}
                      </span>
                    </td>
                    <td className="px-2 py-2.5">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" className="size-8" aria-label={`Actions for ${m.name}`}>
                            <MoreHorizontal className="size-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => setDialog({ editing: m })}>
                            <Pencil /> Edit
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem variant="destructive" disabled={used} onSelect={() => setRemoving(m)}>
                            <Trash2 /> Remove
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <ModelDialog open={!!dialog} onOpenChange={(o) => !o && setDialog(null)} editing={dialog?.editing ?? null} kind={kind} models={models} onSaved={onChange} />

      <AlertDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              It disappears from the studio&apos;s pickers. Videos that already picked it keep working until they choose another model. To hide it for a while instead, turn
              it off.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void remove()}>
              Remove model
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

const priceText = (v: number | null) => (v == null ? "" : String(v));
const parsePrice = (s: string): number | null | "bad" => {
  if (!s.trim()) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : "bad";
};

/** Add a model, or edit one's name and prices. */
function ModelDialog({
  open,
  onOpenChange,
  editing,
  kind: initialKind,
  models,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  editing: AiModel | null;
  kind: ModelKind;
  models: AiModel[];
  onSaved: () => void;
}) {
  const [kind, setKind] = useState<ModelKind>(initialKind);
  const [provider, setProvider] = useState("");
  const [modelId, setModelId] = useState("");
  const [name, setName] = useState("");
  const [prices, setPrices] = useState({ input: "", cached: "", output: "" });
  const [saving, setSaving] = useState(false);
  const [lastOpen, setLastOpen] = useState(false);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) {
      setKind(editing?.kind ?? initialKind);
      setProvider(editing?.provider ?? (initialKind === "llm" ? "openai" : "kie"));
      setModelId(editing?.modelId ?? "");
      setName(editing?.name ?? "");
      setPrices({ input: priceText(editing?.inputPrice ?? null), cached: priceText(editing?.cachedPrice ?? null), output: priceText(editing?.outputPrice ?? null) });
    }
  }

  const vendors = useMemo(() => [...new Set(models.filter((m) => m.kind !== "llm").map((m) => m.provider))].sort(), [models]);
  const p = { input: parsePrice(prices.input), cached: parsePrice(prices.cached), output: parsePrice(prices.output) };
  const pricesOk = kind !== "llm" || (p.input !== "bad" && p.cached !== "bad" && p.output !== "bad" && (p.input == null) === (p.output == null));
  const providerOk = /^[a-z0-9][a-z0-9._-]{0,39}$/.test(provider.trim().toLowerCase());
  const valid = !!name.trim() && (editing || (!!modelId.trim() && providerOk)) && pricesOk;

  const save = async () => {
    if (!valid) return;
    setSaving(true);
    const priceFields =
      kind === "llm" ? { inputPrice: p.input as number | null, cachedPrice: p.cached as number | null, outputPrice: p.output as number | null } : {};
    try {
      if (editing) await adminApi.updateModel(editing.id, { name: name.trim(), ...priceFields });
      else await adminApi.addModel({ kind, provider: provider.trim().toLowerCase(), modelId: modelId.trim(), name: name.trim(), ...priceFields });
      toast.success(editing ? `${name.trim()} saved` : `${name.trim()} added: it shows in the studio now`);
      onOpenChange(false);
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? `Edit ${editing.name}` : "Add a model"}</DialogTitle>
          <DialogDescription>
            {editing ? (
              <>
                {providerName(editing.provider)} · <code className="font-mono">{editing.modelId}</code>
              </>
            ) : (
              "It is offered in the studio as soon as it is added."
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {!editing && (
            <>
              <Field label="Type">
                <Segmented
                  value={kind}
                  onChange={(v) => {
                    setKind(v as ModelKind);
                    setProvider(v === "llm" ? "openai" : "kie");
                  }}
                  options={[
                    ["llm", "Language"],
                    ["image", "Image"],
                    ["video", "Video"],
                  ]}
                />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Provider" hint={kind === "llm" ? "The agents have clients for these providers." : "Kie.ai serves every image and video model with one key."}>
                  {kind === "llm" ? (
                    <Select value={provider} onValueChange={setProvider}>
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {LLM_PROVIDER_IDS.map((id) => (
                          <SelectItem key={id} value={id}>
                            {providerName(id)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <>
                      <Input list="pm-vendors" value={provider} onChange={(e) => setProvider(e.target.value)} placeholder="kie" aria-invalid={!!provider && !providerOk} />
                      <datalist id="pm-vendors">
                        {vendors.map((v) => (
                          <option key={v} value={v} />
                        ))}
                      </datalist>
                    </>
                  )}
                </Field>
                <Field label="Model id" hint={kind === "llm" ? "Exactly as the provider's API names it." : "As Kie.ai's API names it."}>
                  <Input value={modelId} onChange={(e) => setModelId(e.target.value)} placeholder={kind === "llm" ? "e.g. gpt-5.5" : "Kie.ai model id, e.g. veo-3.2"} className="font-mono" />
                </Field>
              </div>
            </>
          )}
          <Field label="Display name" hint="What users see in the pickers.">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Veo 3.2" autoFocus={!!editing} />
          </Field>
          {kind === "llm" && (
            <Field label="Price (USD per 1M tokens)" hint="Leave empty if unknown: usage is then estimated at GPT-5's price and marked as an estimate.">
              <div className="grid grid-cols-3 gap-2">
                {(["input", "cached", "output"] as const).map((k) => (
                  <label key={k} className="flex flex-col gap-1">
                    <span className="text-xs text-muted-foreground capitalize">{k === "cached" ? "Cached input" : k}</span>
                    <Input
                      inputMode="decimal"
                      value={prices[k]}
                      onChange={(e) => setPrices((x) => ({ ...x, [k]: e.target.value }))}
                      placeholder={k === "cached" ? "optional" : "0.00"}
                      aria-invalid={p[k] === "bad"}
                      className="tabular-nums"
                    />
                  </label>
                ))}
              </div>
              {!pricesOk && <span className="text-xs text-destructive">Enter both an input and an output price (numbers ≥ 0), or neither.</span>}
            </Field>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid || saving}>
              {saving && <Loader2 className="animate-spin" />} {editing ? "Save" : "Add model"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
