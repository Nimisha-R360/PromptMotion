import { useId, useRef, useState, type ReactNode } from "react";
import { ChevronDown, X } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type { Vec3 } from "@backend/lib/studio3d/scene-types";

/** 3D Studio · the small inputs of the properties panel. */

const box = "h-7 w-full min-w-0 rounded-md border bg-transparent px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50";

export function Row({ label, children, htmlFor }: { label: string; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="grid grid-cols-[88px_minmax(0,1fr)] items-center gap-2">
      <label htmlFor={htmlFor} className="truncate text-xs text-muted-foreground" title={label}>
        {label}
      </label>
      {children}
    </div>
  );
}

const show = (v: number) => String(Math.round(v * 1000) / 1000);

/** A number: type it, press the arrow keys, or drag its mark sideways. */
export function Num({ value, onChange, label, id, mark, min = -Infinity, max = Infinity, step = 0.1, unit }: { value: number; onChange: (v: number) => void; label: string; id?: string; mark?: ReactNode; min?: number; max?: number; step?: number; unit?: string }) {
  const [text, setText] = useState<string | null>(null);
  const from = useRef<{ x: number; v: number } | null>(null);
  const set = (v: number) => {
    const next = Math.round(Math.min(max, Math.max(min, v)) * 1000) / 1000;
    if (Number.isFinite(next) && next !== value) onChange(next);
  };
  const commit = () => {
    if (text !== null && text.trim() !== "") set(Number(text.replace(",", ".")));
    setText(null);
  };
  return (
    <div className="relative min-w-0">
      {mark && (
        <span
          aria-hidden
          className="absolute inset-y-0 left-0 flex w-5 cursor-ew-resize touch-none items-center justify-center text-[10px] text-muted-foreground select-none"
          onPointerDown={(e) => {
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            from.current = { x: e.clientX, v: value };
          }}
          onPointerMove={(e) => {
            if (from.current) set(from.current.v + Math.round((e.clientX - from.current.x) / 2) * step * (e.shiftKey ? 10 : 1));
          }}
          onPointerUp={() => (from.current = null)}
          onPointerCancel={() => (from.current = null)}
        >
          {mark}
        </span>
      )}
      <input
        id={id}
        aria-label={label}
        inputMode="decimal"
        className={cn(box, "tabular-nums", mark && "pl-5", unit && "pr-7")}
        value={text ?? show(value)}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          else if (e.key === "Escape") {
            setText(null);
            e.currentTarget.blur();
          } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            setText(null);
            set(value + (e.key === "ArrowUp" ? 1 : -1) * step * (e.shiftKey ? 10 : 1));
          }
        }}
      />
      {unit && <span className="pointer-events-none absolute inset-y-0 right-1.5 flex items-center text-[10px] text-muted-foreground">{unit}</span>}
    </div>
  );
}

export function NumRow({ label, ...p }: Omit<Parameters<typeof Num>[0], "id" | "mark">) {
  const id = useId();
  return (
    <Row label={label} htmlFor={id}>
      <Num {...p} id={id} label={label} />
    </Row>
  );
}

const AXES = [
  ["X", "text-red-500"],
  ["Y", "text-green-500"],
  ["Z", "text-blue-500"],
] as const;
export function VecRow({ label, value, onChange, step, min, max, marks }: { label: string; value: Vec3; onChange: (v: Vec3) => void; step?: number; min?: number; max?: number; marks?: [string, string, string] }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="grid grid-cols-3 gap-1">
        {AXES.map(([axis, color], i) => (
          <Num key={axis} label={`${label} ${marks?.[i] ?? axis}`} mark={marks ? marks[i][0] : <span className={color}>{axis}</span>} value={value[i]} step={step} min={min} max={max} onChange={(v) => onChange(value.map((x, j) => (j === i ? v : x)) as Vec3)} />
        ))}
      </div>
    </div>
  );
}

/** A setting from 0 to its most. */
export function Slide({ label, value, onChange, min = 0, max = 1, step = 0.01 }: { label: string; value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number }) {
  const id = useId();
  return (
    <Row label={label} htmlFor={id}>
      <div className="flex items-center gap-2">
        <input id={id} type="range" className="h-7 min-w-0 flex-1 accent-primary" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
        <span className="w-8 text-right text-xs text-muted-foreground tabular-nums">{show(value)}</span>
      </div>
    </Row>
  );
}

export function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex h-7 items-center gap-2 text-xs">
      <input type="checkbox" className="size-3.5 accent-primary" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

/** the select takes no empty value */
const NONE = "-none-";
export type Option = { value: string; label: string };
export function Choice({ label, value, options, onChange }: { label: string; value: string; options: readonly (string | Option)[]; onChange: (v: string) => void }) {
  const list = options.map((o) => (typeof o === "string" ? { value: o, label: o[0].toUpperCase() + o.slice(1) } : o));
  return (
    <Row label={label}>
      <Select value={value || NONE} onValueChange={(v) => onChange(v === NONE ? "" : v)}>
        <SelectTrigger size="sm" aria-label={label} className="h-7! w-full text-xs">
          <SelectValue>{list.find((o) => o.value === value)?.label ?? value}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {list.map((o) => (
            <SelectItem key={o.value} value={o.value || NONE}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Row>
  );
}

export function Color({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    const hex = text?.trim().replace(/^#?/, "#").toLowerCase();
    if (hex && /^#[0-9a-f]{6}$/.test(hex)) onChange(hex);
    setText(null);
  };
  return (
    <Row label={label}>
      <div className="flex items-center gap-1.5">
        <input type="color" aria-label={label} className="h-7 w-9 shrink-0 cursor-pointer rounded-md border bg-transparent p-0.5" value={value} onChange={(e) => onChange(e.target.value)} />
        <input aria-label={`${label}, as a code`} className={cn(box, "font-mono")} value={text ?? value} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} />
      </div>
    </Row>
  );
}

export function TextRow({ label, value, onChange, max, long }: { label: string; value: string; onChange: (v: string) => void; max: number; long?: boolean }) {
  const id = useId();
  return long ? (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </label>
      <textarea id={id} rows={2} maxLength={max} className={cn(box, "h-auto resize-y py-1.5")} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  ) : (
    <Row label={label} htmlFor={id}>
      <input id={id} maxLength={max} className={box} value={value} onChange={(e) => onChange(e.target.value)} />
    </Row>
  );
}

export function Section({ title, onRemove, children, closed }: { title: string; onRemove?: () => void; children?: ReactNode; closed?: boolean }) {
  return (
    <Collapsible defaultOpen={!closed} className="border-b">
      <div className="flex h-9 items-center gap-1 pr-2 pl-3">
        <CollapsibleTrigger className="group flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs font-medium">
          <ChevronDown className="size-3.5 -rotate-90 text-muted-foreground transition-transform group-data-[state=open]:rotate-0" />
          <span className="truncate">{title}</span>
        </CollapsibleTrigger>
        {onRemove && (
          <button type="button" aria-label={`Remove ${title.toLowerCase()}`} title="Remove" onClick={onRemove} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
            <X className="size-3.5" />
          </button>
        )}
      </div>
      <CollapsibleContent className="flex flex-col gap-2 px-3 pb-3">{children}</CollapsibleContent>
    </Collapsible>
  );
}
