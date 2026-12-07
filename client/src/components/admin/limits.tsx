import { useMemo, useState } from "react";
import { Gauge, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { adminApi, type LimitInput } from "@/lib/admin-api";
import type { AiModel, TokenLimit } from "@backend/lib/admin/types";
import { fmtExact, fmtNum, LimitMeter, limitTitle, providerName, Switch } from "./parts";

const PRESETS = [100_000, 1_000_000, 10_000_000, 100_000_000];

/** Token limits: caps per day / month for all models, a provider or a model — enforced before every model call. */
export function LimitsTab({ limits, models, usedModels, onChange }: { limits: TokenLimit[]; models: AiModel[]; usedModels: string[]; onChange: () => void }) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<TokenLimit | null>(null);
  const [removing, setRemoving] = useState<TokenLimit | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const toggle = async (l: TokenLimit, enabled: boolean) => {
    setBusy(l.id);
    try {
      await adminApi.updateLimit(l.id, { enabled });
      toast.success(enabled ? "Limit on" : "Limit off: not enforced");
      onChange();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const remove = async () => {
    const l = removing;
    setRemoving(null);
    if (!l) return;
    setBusy(l.id);
    try {
      await adminApi.deleteLimit(l.id);
      toast.success("Limit removed");
      onChange();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted-foreground">
          A limit caps the tokens used per day or per month. When one is reached, model calls it covers are refused until it resets: the studio keeps working with its
          built-in fallbacks and tells the user why. Changes apply within seconds, no deploy needed.
        </p>
        <Button onClick={() => setAdding(true)}>
          <Plus /> Add limit
        </Button>
      </div>

      {!limits.length ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed py-14 text-center">
          <Gauge className="size-6 text-muted-foreground" />
          <div>
            <p className="text-sm font-medium">No token limits</p>
            <p className="mt-1 text-sm text-muted-foreground">Usage is unlimited. Add a daily or monthly cap to control spend.</p>
          </div>
          <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
            <Plus /> Add limit
          </Button>
        </div>
      ) : (
        <ul className="grid gap-3 lg:grid-cols-2">
          {limits.map((l) => (
            <li key={l.id} className={cn("flex flex-col gap-3 rounded-xl border bg-card p-4", !l.enabled && "opacity-70")}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{limitTitle(l)}</p>
                  <p className="text-xs text-muted-foreground">
                    {fmtExact(l.maxTokens)} tokens per {l.period}
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  {busy === l.id && <Loader2 className="size-4 animate-spin text-muted-foreground" />}
                  <Switch checked={l.enabled} onChange={(v) => void toggle(l, v)} disabled={busy === l.id} label={l.enabled ? "Turn the limit off" : "Turn the limit on"} />
                  <Button variant="ghost" size="icon" className="size-8" onClick={() => setEditing(l)} aria-label="Change the limit" title="Change the limit">
                    <Pencil className="size-3.5" />
                  </Button>
                  <Button variant="ghost" size="icon" className="size-8 text-destructive hover:text-destructive" onClick={() => setRemoving(l)} aria-label="Remove the limit" title="Remove">
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </div>
              <LimitMeter limit={l} />
            </li>
          ))}
        </ul>
      )}

      <LimitDialog open={adding} onOpenChange={setAdding} models={models} usedModels={usedModels} onSaved={onChange} />
      <LimitDialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)} editing={editing} models={models} usedModels={usedModels} onSaved={onChange} />

      <AlertDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this limit?</AlertDialogTitle>
            <AlertDialogDescription>
              {removing && `${limitTitle(removing)} will no longer be capped at ${fmtExact(removing.maxTokens)} tokens per ${removing.period}.`} To pause it instead, turn it off.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void remove()}>
              Remove limit
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** Add a limit, or change one's cap. */
function LimitDialog({
  open,
  onOpenChange,
  editing,
  models,
  usedModels,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  editing?: TokenLimit | null;
  models: AiModel[];
  usedModels: string[];
  onSaved: () => void;
}) {
  const [scope, setScope] = useState<LimitInput["scope"]>("global");
  const [target, setTarget] = useState("");
  const [period, setPeriod] = useState<LimitInput["period"]>("day");
  const [max, setMax] = useState("1000000");
  const [saving, setSaving] = useState(false);
  const [lastOpen, setLastOpen] = useState(false);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) {
      setScope(editing?.scope ?? "global");
      setTarget(editing?.target ?? "");
      setPeriod(editing?.period ?? "day");
      setMax(String(editing?.maxTokens ?? 1_000_000));
    }
  }

  // providers and models a limit can be for: the language models of the catalog, the local model, and any model seen in usage
  const providers = useMemo(() => ["local", ...new Set(models.filter((m) => m.kind === "llm").map((m) => m.provider))], [models]);
  const modelOptions = useMemo(() => {
    const ids = new Map<string, string>();
    for (const m of models.filter((x) => x.kind === "llm")) ids.set(m.modelId, `${m.name} · ${providerName(m.provider)}`);
    for (const m of usedModels) if (!ids.has(m)) ids.set(m, m);
    return [...ids.entries()];
  }, [models, usedModels]);

  const value = Number(max.replace(/[^\d]/g, ""));
  const valid = value > 0 && (scope === "global" || !!target);

  const save = async () => {
    if (!valid) return;
    setSaving(true);
    try {
      if (editing) await adminApi.updateLimit(editing.id, { maxTokens: value });
      else await adminApi.addLimit({ scope, target: scope === "global" ? null : target, period, maxTokens: value });
      toast.success(editing ? "Limit updated" : "Limit added: it applies from the next model call");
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
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{editing ? "Change limit" : "Add a token limit"}</DialogTitle>
          <DialogDescription>{editing ? `${limitTitle(editing)}, per ${editing.period}.` : "Tokens counted are input + output of every model call it covers."}</DialogDescription>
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
              <Field label="Applies to">
                <Segmented
                  value={scope}
                  onChange={(v) => {
                    setScope(v as LimitInput["scope"]);
                    setTarget("");
                  }}
                  options={[
                    ["global", "All models"],
                    ["provider", "A provider"],
                    ["model", "A model"],
                  ]}
                />
              </Field>
              {scope !== "global" && (
                <Field label={scope === "provider" ? "Provider" : "Model"}>
                  <Select value={target} onValueChange={setTarget}>
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder={scope === "provider" ? "Choose a provider" : "Choose a model"} />
                    </SelectTrigger>
                    <SelectContent>
                      {scope === "provider"
                        ? providers.map((p) => (
                            <SelectItem key={p} value={p}>
                              {providerName(p)}
                            </SelectItem>
                          ))
                        : modelOptions.map(([id, label]) => (
                            <SelectItem key={id} value={id}>
                              {label}
                            </SelectItem>
                          ))}
                    </SelectContent>
                  </Select>
                </Field>
              )}
              <Field label="Period">
                <Segmented
                  value={period}
                  onChange={(v) => setPeriod(v as LimitInput["period"])}
                  options={[
                    ["day", "Per day"],
                    ["month", "Per month"],
                  ]}
                />
              </Field>
            </>
          )}
          <Field label="Maximum tokens" hint={value > 0 ? `${fmtExact(value)} tokens (${fmtNum(value)})` : "Enter a number above 0"}>
            <Input inputMode="numeric" value={max} onChange={(e) => setMax(e.target.value)} aria-invalid={!(value > 0)} className="tabular-nums" autoFocus={!!editing} />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {PRESETS.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setMax(String(p))}
                  className={cn(
                    "rounded-full border px-2.5 py-0.5 text-xs transition-colors",
                    value === p ? "border-primary bg-primary/10 text-foreground" : "text-muted-foreground hover:border-primary/50 hover:text-foreground",
                  )}
                >
                  {fmtNum(p)}
                </button>
              ))}
            </div>
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid || saving}>
              {saving && <Loader2 className="animate-spin" />} {editing ? "Save" : "Add limit"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-medium">{label}</span>
      {children}
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </div>
  );
}

export function Segmented({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <div role="radiogroup" className="flex rounded-lg bg-muted p-0.5 text-sm">
      {options.map(([id, label]) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={value === id}
          onClick={() => onChange(id)}
          className={cn("flex-1 rounded-md px-3 py-1.5 transition-colors", value === id ? "bg-background font-medium text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
