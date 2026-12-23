import "server-only";
import { z } from "zod";
import { CancelledError, currentSignal, throwIfCancelled } from "@agents/cancel";
import { adminGate, parseJsonLoose } from "@agents/llm";
import { cloudVisionChat, isProviderUnavailable, type CloudProvider } from "@agents/llm-providers";
import { visionTarget } from "@agents/agent-models";
import { traced } from "@agents/trace";
import { withUsage } from "@agents/usage";
import type { AgentId } from "@backend/lib/agent-registry";
import { composeSystem, type PromptDef } from "@agents/prompts";
import type { UsagePurpose } from "@backend/lib/usage-types";
import { jsonSchemaOf } from "./structured";

/**
 * Model gateway · vision. Looks at images with the active cloud provider's cheaper model (Claude Haiku / GPT mini):
 * the critic's checks and the endplay's continuity pass. The local model and Groq can't see images: then
 * `visionProvider()` is null and callers decide (content safety fails closed in production, quality checks are skipped).
 */

export class VisionUnavailableError extends Error {
  constructor(message = "No model that can look at images is configured: select Claude or ChatGPT in the model settings.") {
    super(message);
    this.name = "VisionUnavailableError";
  }
}

const TIMEOUT_MS = 90_000;

export interface VisionTarget {
  provider: CloudProvider;
  apiKey: string;
  model: string;
}

/**
 * The provider + model that would answer an agent's vision call now (its admin choice, else the active provider's
 * aux model), or null when none can.
 */
export async function visionProvider(agent: AgentId = "critic"): Promise<VisionTarget | null> {
  return visionTarget(agent).catch(() => null);
}

export interface VisionOptions<T> {
  prompt: Readonly<PromptDef>;
  dynamic?: string;
  text: string;
  images: { label: string; data: Buffer; mime: string }[];
  schema: z.ZodType<T>;
  purpose?: UsagePurpose;
  /** the agent looking (admin console · Agents): picks its model and labels its trace */
  agent?: AgentId;
  /** room for the answer, thinking included (default 2000) */
  maxTokens?: number;
  /** ChatGPT: "high" to see small details (default "low") */
  detail?: "low" | "high";
  /** another model of the same provider than the agent's (e.g. a stronger one for a harder look) */
  model?: string;
}

/** One validated answer about the images; a transient provider error is retried once. */
export async function visionJson<T>(o: VisionOptions<T>): Promise<T> {
  const agent = o.agent ?? "critic";
  const found = await visionProvider(agent);
  if (!found) throw new VisionUnavailableError();
  const target = o.model ? { ...found, model: o.model } : found;
  return withUsage({ agent }, () =>
    traced({ agent, kind: "vision", provider: target.provider, model: target.model, detail: `${o.images.length} image${o.images.length === 1 ? "" : "s"}` }, () => look(o, target)),
  );
}

async function look<T>(o: VisionOptions<T>, target: VisionTarget): Promise<T> {
  // admin console: a model turned off or a token limit reached stops the call like any other
  await adminGate(target.provider, target.model);
  const schema = jsonSchemaOf(o.schema);
  let last: unknown;
  for (let attempt = 1; attempt <= 2; attempt++) {
    throwIfCancelled();
    const job = currentSignal();
    const signal = job ? AbortSignal.any([job, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS);
    try {
      const text = await cloudVisionChat(target, {
        system: composeSystem(o.prompt.system, o.dynamic),
        text: o.text,
        images: o.images,
        schema,
        signal,
        purpose: o.purpose,
        maxTokens: o.maxTokens,
        detail: o.detail,
      });
      const value = parseJsonLoose<unknown>(text);
      const parsed = o.schema.safeParse(value);
      if (parsed.success) return parsed.data;
      // the answer inside a copy of the schema's outline: {"type":"object","properties":{…the answer…}}
      const inner = schemaWrapped(value);
      const unwrapped = inner === undefined ? null : o.schema.safeParse(inner);
      if (unwrapped?.success) return unwrapped.data;
      last = new Error(`invalid review: ${parsed.error.issues[0]?.message ?? "schema mismatch"}`);
    } catch (e) {
      if (job?.aborted) throw new CancelledError();
      last = e;
      const transient = (e as Error).name === "TimeoutError" || isProviderUnavailable(e);
      if (!transient) break;
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

/**
 * The answer a model put inside a copy of the schema's outline (`{"type": "object", "properties": {answer}}`, seen
 * from a cheap vision model on a schema with arrays of objects), or undefined when it isn't wrapped like that.
 */
export function schemaWrapped(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  if (v.type !== "object" || !v.properties || typeof v.properties !== "object" || Array.isArray(v.properties)) return undefined;
  return v.properties;
}
