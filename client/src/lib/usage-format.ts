import type { PromptUsage, UsagePurpose } from "@backend/lib/usage-types";

/** $17.36 · $0.024 under a dollar (a prompt costs cents) · $0.0002 under a cent · −$0.12 when over the credit */
export function fmtUsd(v: number): string {
  const a = Math.abs(v);
  const s = a === 0 ? "0.00" : a < 0.01 ? a.toFixed(4) : a < 1 ? a.toFixed(3).replace(/0$/, "") : a.toFixed(2);
  return `${v < 0 ? "−" : ""}$${s}`;
}

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
/** 8,412 · 412K · 2.4M */
export const fmtTokens = (n: number) => (n >= 100_000 ? compact.format(n) : Math.round(n).toLocaleString("en"));

export const PROVIDER_LABEL: Record<string, string> = { openai: "ChatGPT", anthropic: "Claude", groq: "Groq", local: "Local model" };

/** where the user can read their real balance */
export const BILLING_HINT: Record<string, string> = {
  openai: "platform.openai.com → Settings → Billing",
  anthropic: "console.anthropic.com → Billing",
  groq: "console.groq.com → Billing",
};

export const PURPOSE_LABEL: Record<UsagePurpose, string> = {
  director: "Chat",
  outline: "Outline",
  design: "Slide design",
  narration: "Voiceover script",
  film: "AI film shot lists",
  memory: "Memory",
  "key-check": "Key checks",
  other: "Other",
};

/** `meta.usage` on a reply, if it is one */
export function promptUsageOf(meta: Record<string, unknown> | null | undefined): PromptUsage | null {
  const u = meta?.usage as Partial<PromptUsage> | undefined;
  return u && typeof u.total === "number" && typeof u.costUsd === "number" && typeof u.provider === "string" ? (u as PromptUsage) : null;
}
