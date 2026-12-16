/**
 * Evaluate the AI video director: send it the fixed requests in agents/evals/director.ts, as a team member would,
 * and grade each plan automatically. Uses the app's text model (the "film" model chosen in the admin console):
 * about 5 cents a request, about 45 cents for all 8. No kie.ai credits: nothing is made.
 *
 * The requests run one after another, like a team's day: each sees who the earlier ones cast, so casting variety is
 * checked too. A made-up brand kit is given to the director for this run only (the team's kit isn't read or changed);
 * nothing is saved except the usage record and a report in DATA_DIR/evals/.
 *
 *   npm run eval:director -- --yes                      all requests
 *   npm run eval:director -- --yes --only hindi,vague   some of them
 *
 * Without --yes it only says what it would send and what that costs. Exit code 0 when everything passes, 1 when
 * something fails, 2 when it couldn't run.
 */
import fs from "node:fs";
import path from "node:path";
import { directFilm } from "@agents/film";
import { agentForPurpose, llmTarget } from "@agents/agent-models";
import { DIRECTOR_CASES, gradeDirector, lookAlikes, TEST_BRAND, TEST_SCREENS, type DirectorAnswer, type Graded } from "@agents/evals/director";
import { DATA_DIR, one } from "@/lib/db";
import { brandBrief } from "@/lib/brand";
import { EMPTY_BRAND } from "@/lib/brand-types";
import { narratorFor } from "@/lib/film/chat";
import { recentCast } from "@/lib/film/data";
import { normalizePlan } from "@/lib/film/plan";
import { DEFAULT_FILM_SETTINGS, estimateCredits } from "@/lib/film/types";

const args = process.argv.slice(2);
const only = (() => {
  const i = args.indexOf("--only");
  return i >= 0 ? new Set((args[i + 1] ?? "").split(",").map((s) => s.trim())) : null;
})();
const cases = DIRECTOR_CASES.filter((c) => !only || only.has(c.id));

void (async () => {
  const target = await llmTarget(agentForPurpose("film"), false);
  const model = target ? `${target.provider}/${target.model}` : "the local model";
  if (!cases.length) {
    console.error(`No such case. Cases: ${DIRECTOR_CASES.map((c) => c.id).join(", ")}`);
    process.exit(2);
  }
  if (!args.includes("--yes")) {
    console.log(`This sends ${cases.length} request${cases.length > 1 ? "s" : ""} to the director (${model}): about $${(cases.length * 0.055).toFixed(2)} of text AI, no kie.ai credits.`);
    console.log(cases.map((c) => `  ${c.id}: ${c.request}`).join("\n"));
    console.log("Add --yes to run it.");
    process.exit(0);
  }
  console.log(`Director evaluation: ${cases.length} requests on ${model}\n`);
  const started = new Date();
  const results: { id: string; request: string; seconds: number; graded: Graded[]; answer: DirectorAnswer | null; error?: string }[] = [];
  const people: { case: string; name: string; look: string }[] = [];
  let cast = await recentCast("none");
  for (const c of cases) {
    // started the way the app starts one from the home page (client/src/lib/films-api.ts startAi): 15 seconds, cartoon
    const film = { title: "New film", style: "cartoon3d" as const, aspect: "16:9" as const, settings: { ...DEFAULT_FILM_SETTINGS, targetSeconds: 15 }, plan: null, items: [], stage: "plan" as const, chat: [] };
    const context = { brand: brandBrief(c.brand ? { ...EMPTY_BRAND, ...TEST_BRAND, logo: "logo-test" } : EMPTY_BRAND), screens: c.brand ? TEST_SCREENS : [], recentCast: cast };
    const t = Date.now();
    try {
      const turn = await directFilm(film, c.request, undefined, undefined, context);
      const plan = turn.plan ? normalizePlan(turn.plan) : null;
      const s = film.settings;
      const answer: DirectorAnswer = {
        reply: turn.reply,
        plan,
        aspect: turn.aspect,
        credits: plan ? plan.characters.length * estimateCredits("look", s) + plan.shots.reduce((a, x) => a + estimateCredits("frame", s, x) + estimateCredits("clip", s, x), 0) : 0,
        voiceSwitched: plan ? !!narratorFor(plan, s) : false,
      };
      const graded = gradeDirector(c, answer);
      results.push({ id: c.id, request: c.request, seconds: Math.round((Date.now() - t) / 100) / 10, graded, answer });
      if (plan) {
        const mine = plan.characters.filter((x) => x.kind === "person" || x.kind === "character");
        people.push(...mine.map((x) => ({ case: c.id, name: x.name, look: x.look })));
        cast = [...mine.map((x) => `${x.name} (${x.kind}): ${x.look.slice(0, 120)}`), ...cast].slice(0, 6);
      }
    } catch (e) {
      results.push({ id: c.id, request: c.request, seconds: Math.round((Date.now() - t) / 100) / 10, graded: [{ check: "the director answered", ok: false, detail: (e as Error).message }], answer: null, error: (e as Error).message });
    }
    const r = results[results.length - 1];
    const bad = r.graded.filter((g) => !g.ok);
    console.log(`${bad.length ? "FAIL" : "PASS"}  ${c.id.padEnd(12)} ${r.graded.length - bad.length}/${r.graded.length} checks${r.answer?.plan ? `, ${r.answer.plan.shots.length} shots, ${r.answer.credits} credits` : ""} (${r.seconds} s)`);
    for (const g of bad) console.log(`        ✗ ${g.check}${g.detail ? `: ${g.detail}` : ""}`);
  }
  const twins = lookAlikes(people);
  const passed = results.filter((r) => r.graded.every((g) => g.ok)).length;
  const checks = results.flatMap((r) => r.graded);
  const usd = Number((await one<{ usd: string }>(`SELECT coalesce(sum(cost_usd), 0)::text AS usd FROM llm_usage WHERE created_at >= $1`, [started]).catch(() => null))?.usd ?? 0);
  console.log(`\n${passed}/${results.length} requests passed every check (${checks.filter((g) => g.ok).length}/${checks.length} checks).`);
  console.log(twins.length ? `Casting: the same-looking person in two videos: ${twins.join("; ")}` : "Casting: everyone cast looks different.");
  console.log(`Cost: text AI $${usd.toFixed(3)} (all of the app's use while it ran), no kie.ai credits.`);
  const file = path.join(DATA_DIR, "evals", `director-${started.toISOString().replace(/[:.]/g, "-")}.json`);
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.writeFile(file, JSON.stringify({ at: started, model, passed, total: results.length, usd, twins, results }, null, 1));
  console.log(`Report: ${file}`);
  process.exit(passed === results.length ? 0 : 1);
})();
