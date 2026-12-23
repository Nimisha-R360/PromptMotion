// Live check of video generation on kie.ai with the default video model (Veo 3.1, fast tier), through the same
// kieGenerate() path the slide agent uses. It makes a real, paid request (~60 kie.ai credits, about 1–3 minutes),
// so it only runs when asked:
//
//   cd backend && KIE_LIVE=1 KIE_API_KEY=... npm test -- --test-name-pattern="kie live"
//
// Without KIE_LIVE=1 it is skipped, so the normal `npm test` never spends credits.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { kieGenerate } from "@agents/generators/kie";
import { GenerationError } from "@agents/generators/common";
import { DEFAULT_MEDIA_MODELS } from "@backend/lib/media-models";

const live = process.env.KIE_LIVE === "1";

test("kie live: the default video model makes a clip", { skip: !live && "set KIE_LIVE=1 to run (paid kie.ai request)", timeout: 21 * 60_000 }, async () => {
  const model = DEFAULT_MEDIA_MODELS.video;
  const stages: string[] = [];
  const started = Date.now();
  try {
    const clip = await kieGenerate(
      "video",
      model,
      { prompt: "Cinematic shot of calm ocean waves at sunrise, soft golden light, slow camera push-in.", seconds: 4, aspect: "16:9" },
      (p) => {
        if (stages.at(-1) !== p.stage) stages.push(p.stage);
      },
    );
    // with Veo 3.1 down on Kie, the clip comes from its fallback model (agents/generators/kie.ts VIDEO_FALLBACK)
    const made = clip.fallbackFrom ? `${clip.model} (fallback: ${clip.fallbackFrom} failed on Kie's side)` : clip.model;
    // keep the clip to watch: backend/data/test-output/kie-live-<model>-<time>.mp4 (the test runs from backend/)
    const dir = path.resolve("data/test-output");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `kie-live-${clip.model}-${new Date().toISOString().replace(/[:.]/g, "-")}.mp4`);
    fs.writeFileSync(file, clip.data);
    console.log(`[kie live] saved ${file}`);
    console.log(`[kie live] ${made}: ${clip.mime}, ${clip.data.length} bytes, ${clip.seconds ?? "?"} s, ${clip.credits ?? "?"} credits, ${Math.round((Date.now() - started) / 1000)} s; stages ${stages.join(" → ")}`);
    assert.equal(clip.kind, "video");
    assert.match(clip.mime, /^video\//);
    assert.ok(clip.data.length > 10_000, "the clip is unexpectedly small");
    assert.ok((clip.seconds ?? 0) > 0, "the clip has no length");
  } catch (e) {
    // say exactly what kie.ai answered, so a failure here tells why generation fails in the app
    const why = e instanceof GenerationError ? `${e.message} (retryable: ${e.retryable})` : String(e);
    assert.fail(`[kie live] ${model} failed after ${Math.round((Date.now() - started) / 1000)} s, stages ${stages.join(" → ") || "none"}: ${why}`);
  }
});
