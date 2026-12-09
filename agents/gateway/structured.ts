import "server-only";
import { z } from "zod";
import { chatJson } from "@agents/llm";
import type { AgentId } from "@backend/lib/agent-registry";
import { composeSystem, promptTag, type PromptDef } from "@agents/prompts";
import type { UsagePurpose } from "@backend/lib/usage-types";

/**
 * Model gateway · structured LLM output. Every service prompt goes through here:
 *   versioned prompt (static, cached) + dynamic part → chatJson (admin limits, usage ledger, Stop, timeouts)
 *   → zod validation → ONE repair attempt with the validation problems → StructuredOutputError.
 * Callers keep a rule-based fallback for when this throws (provider down, limit reached, invalid twice).
 */

export class StructuredOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StructuredOutputError";
  }
}

export interface StructuredOptions<T> {
  prompt: Readonly<PromptDef>;
  /** per-call context (project state, style bible, cast): goes after the cacheable static part */
  dynamic?: string;
  /** the request, with every piece of user text fenced by dataBlock() */
  user: string;
  schema: z.ZodType<T>;
  maxTokens?: number;
  temperature?: number;
  /** the provider's cheaper model */
  aux?: boolean;
  purpose?: UsagePurpose;
  /** the agent calling (admin console · Agents): picks its model and labels its trace */
  agent?: AgentId;
}

export interface Structured<T> {
  value: T;
  /** "<id>@<version>" of the prompt that produced it */
  promptVersion: string;
}

/** zod's implicit ±2^53 bounds on integers: meaningless, and they would bloat a llama.cpp grammar */
const SAFE_BOUND = new Set([Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER]);
function tidy(s: unknown): unknown {
  if (Array.isArray(s)) return s.map(tidy);
  if (!s || typeof s !== "object") return s;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(s as Record<string, unknown>)) {
    if (k === "$schema" || ((k === "minimum" || k === "maximum") && typeof v === "number" && SAFE_BOUND.has(v))) continue;
    out[k] = tidy(v);
  }
  return out;
}

const schemaCache = new WeakMap<z.ZodType, Record<string, unknown>>();
/** JSON schema of a zod schema (input side, so trimming transforms are allowed), without the $schema header. */
export function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  let js = schemaCache.get(schema);
  if (!js) {
    js = tidy(z.toJSONSchema(schema, { io: "input", unrepresentable: "any" })) as Record<string, unknown>;
    schemaCache.set(schema, js);
  }
  return js;
}

const issuesOf = (e: z.ZodError) =>
  e.issues
    .slice(0, 6)
    .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
    .join("; ");

const INVALID_JSON = /invalid JSON/i;

export async function structured<T>(o: StructuredOptions<T>): Promise<Structured<T>> {
  const system = composeSystem(o.prompt.system, o.dynamic);
  const schema = jsonSchemaOf(o.schema);
  const tag = promptTag(o.prompt);
  let problem = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const user =
      attempt === 1 ? o.user : `${o.user}\n\nYour previous answer was not valid (${problem}). Answer again with JSON that matches the schema exactly.`;
    let raw: unknown;
    try {
      raw = await chatJson<unknown>({ system, user, schema, maxTokens: o.maxTokens, temperature: o.temperature, aux: o.aux, purpose: o.purpose, agent: o.agent });
    } catch (e) {
      // a truncated / malformed answer gets the repair attempt; anything else (provider down, Stop, limits) is the caller's
      if (attempt === 1 && INVALID_JSON.test((e as Error).message)) {
        problem = "it was not valid JSON";
        continue;
      }
      throw e;
    }
    const parsed = o.schema.safeParse(raw);
    if (parsed.success) return { value: parsed.data, promptVersion: tag };
    problem = issuesOf(parsed.error);
  }
  throw new StructuredOutputError(`${tag} returned invalid output twice: ${problem}`);
}
