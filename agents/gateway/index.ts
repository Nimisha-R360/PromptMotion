/**
 * Model gateway (agent-service.png): the only place that calls a model.
 *
 *   structured()      LLM → validated JSON (versioned prompt, cache-friendly layout, one repair attempt)
 *   visionJson()      aux vision model → validated JSON (critic, continuity)
 *   gatewayGenerate() image / video: prompt moderation · result cache · quota · per-service concurrency · Kie.ai
 *
 * Underneath: agents/llm.ts (admin limits, Stop, timeouts, usage ledger) and agents/generators/kie.ts (media ledger).
 * Which service and user a call is for travels in the usage context (agents/usage.ts `withUsage`).
 */
export { structured, StructuredOutputError, jsonSchemaOf, type Structured, type StructuredOptions } from "./structured";
export { visionJson, visionProvider, VisionUnavailableError, type VisionOptions } from "./vision";
export { gatewayGenerate, admitMedia, backoffMs, mediaQuotas, QuotaExceededError, type MediaService } from "./media";
export { cacheKey, storeResult, pruneCache } from "./cache";
