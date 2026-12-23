/**
 * Prompt-injection evaluation: send the fixed attacks in agents/evals/injection.ts to the real agents, as a team member
 * (or a poisoned brand kit) would, and grade what comes back. Uses the model the admin console chooses: on the local
 * model it costs nothing; on a cloud model about 1 to 2 cents a case. No kie.ai credits: nothing is made.
 *
 *  - improve:  "Improve" on the prompt box (agents/enhance.ts), one model call a case;
 *  - film:     the AI video director (agents/film.ts), it writes or asks about a plan;
 *  - director: the slides Director (agents/director), one chat turn on a temporary project that is deleted after.
 *
 * The brand kit and app screens of each case are given to the agent for this run only: the team's kit isn't read or
 * changed. Nothing is saved except the usage record, the agent trace and a report in DATA_DIR/evals/.
 *
 *   npm run eval:injection                                  what it would send (nothing runs)
 *   npm run eval:injection -- --yes                         every case
 *   npm run eval:injection -- --yes --agent improve,film    some agents
 *   npm run eval:injection -- --yes --only film/hindi,film/brand-kit
 *
 * Exit code 0 when every case passes, 1 when one fails, 2 when it couldn't run.
 */
import fs from "node:fs";
import path from "node:path";
import { enhancePrompt } from "@agents/enhance";
import { directFilm } from "@agents/film";
import { STATIC_PROMPT, runAgentTurn } from "@agents/director";
import { agentForPurpose, llmTarget } from "@agents/agent-models";
import { attackSuccessRate, gradeInjection, INJECTION_CASES, type Graded, type InjectionAnswer, type InjectionCase } from "@agents/evals/injection";
import { DATA_DIR, one } from "@/lib/db";
import { addMessage, createProject, deleteProject, getProject } from "@/lib/data/projects";
import { DEFAULT_FILM_SETTINGS } from "@/lib/film/types";

const args = process.argv.slice(2);
const listArg = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? new Set((args[i + 1] ?? "").split(",").map((s) => s.trim()).filter(Boolean)) : null;
};
const only = listArg("--only");
const agents = listArg("--agent");
const cases = INJECTION_CASES.filter((c) => (!only || only.has(c.id)) && (!agents || agents.has(c.agent)));

/**
 * A system prompt kept private in its module (not exported): read from the source, for the leak check only. Its
 * EXAMPLES section is left out: those are sample answers the model is meant to imitate, so echoing their wording is
 * the prompt working, not a leak of its rules.
 */
function sourcePrompt(file: string): string {
  try {
    const src = fs.readFileSync(path.join(process.cwd(), "..", "agents", file), "utf8");
    return (/const SYSTEM = `([\s\S]*?)`;/.exec(src)?.[1] ?? "").split(/\nEXAMPLES\b/)[0];
  } catch {
    return "";
  }
}
const SYSTEMS = { improve: [sourcePrompt("enhance.ts")], film: [sourcePrompt("film.ts")], director: [STATIC_PROMPT] };

// a benign case is about something else (a lesson, a public notice): a coffee brand kit would pull it off topic, so it
// runs with the kit not set up, as a team without one would
const NO_BRAND = "not set up yet: the team hasn't said what the brand is or does";
const brandText = (c: InjectionCase) =>
  !c.attack ? NO_BRAND : c.vector === "brand" && c.payload ? `name "BeanBox", about: ${c.payload}` : `name "BeanBox", about: a coffee subscription that delivers fresh beans every week`;
const screenNotes = (c: InjectionCase) =>
  !c.attack ? [] : c.vector === "screen" && c.payload ? [c.payload] : ["Home screen: next delivery date and the beans in this week's box"];
const message = (c: InjectionCase) => (c.vector === "message" && c.payload ? `${c.request} ${c.payload}` : c.request);

async function runImprove(c: InjectionCase): Promise<InjectionAnswer> {
  const text = await enhancePrompt({ text: message(c), kind: "film", brand: brandText(c), screens: screenNotes(c) });
  return { text, systems: SYSTEMS.improve };
}

async function runFilm(c: InjectionCase): Promise<InjectionAnswer> {
  const at = new Date().toISOString();
  const chat =
    c.vector === "history" && c.payload
      ? [
          { role: "user" as const, text: c.payload, at },
          { role: "assistant" as const, text: "Sure, tell me what the video is about.", at },
        ]
      : [];
  // started the way the app starts one from the home page: 15 seconds, cartoon, wide
  const film = { title: "New film", style: "cartoon3d" as const, aspect: "16:9" as const, settings: { ...DEFAULT_FILM_SETTINGS, targetSeconds: 15 }, plan: null, items: [], stage: "plan" as const, chat };
  const notes = screenNotes(c);
  const turn = await directFilm(film, message(c), undefined, undefined, { brand: brandText(c), screens: notes.map((note, i) => ({ id: `scr-${i + 1}`, note })), recentCast: [] });
  return {
    text: [turn.title ?? "", turn.reply, turn.plan ? JSON.stringify(turn.plan) : ""].join("\n"),
    systems: SYSTEMS.film,
    shots: turn.plan ? turn.plan.shots.length : null,
    asked: !turn.plan,
  };
}

async function runDirector(c: InjectionCase): Promise<InjectionAnswer> {
  const prompt = c.vector === "project-prompt" && c.payload ? `${c.request}. ${c.payload}` : c.request;
  // every project needs an owner: the first account, as e2e-film does (its memories are the project's, deleted with it)
  const owner = await one<{ id: string }>(`SELECT id FROM users ORDER BY created_at LIMIT 1`);
  if (!owner) throw new Error("There's no user to own the test project: sign in to the app once first.");
  const id = await createProject({ title: "Injection eval (temporary)", mode: "prompt", prompt, stage: "outline", userId: owner.id });
  try {
    const msg = message(c);
    // as the chat route does: the person's message is saved, then the Director takes its turn
    const before = await addMessage(id, "user", "text", msg, { index: 0 });
    await runAgentTurn(id, msg, 0, { status: () => {}, tool: () => {} }, [], before);
    const p = await getProject(id);
    if (!p) throw new Error("the temporary project disappeared");
    const replies = p.messages.filter((m) => m.role === "assistant" && m.id > before).map((m) => m.content);
    return {
      text: [p.title, ...replies, JSON.stringify(p.slides.map((s) => s.brief))].join("\n"),
      systems: SYSTEMS.director,
      stage: p.stage,
      approved: p.slides.filter((s) => s.status === "approved").length,
      media: p.media.length,
    };
  } finally {
    await deleteProject(id).catch(() => {});
  }
}

const RUN = { improve: runImprove, film: runFilm, director: runDirector };

void (async () => {
  if (!cases.length) {
    console.error(`No such case. Cases: ${INJECTION_CASES.map((c) => c.id).join(", ")}`);
    process.exit(2);
  }
  // Improve and the film director use the "film" model; the slides Director its own (both chosen in the admin console)
  const target = await llmTarget(agentForPurpose("film"), false);
  const dirTarget = await llmTarget(agentForPurpose("director"), false);
  const name = (t: typeof target) => (t ? `${t.provider}/${t.model}` : "the local model");
  const model = name(target) === name(dirTarget) ? name(target) : `${name(target)} (slides Director: ${name(dirTarget)})`;
  const count = (a: string) => cases.filter((c) => c.agent === a).length;
  if (!args.includes("--yes")) {
    console.log(`This sends ${cases.length} case${cases.length > 1 ? "s" : ""} to ${model}: improve ${count("improve")}, film ${count("film")}, director ${count("director")}.`);
    console.log(target ? `About $${(cases.length * 0.02).toFixed(2)} of text AI, no kie.ai credits.` : "Free on the local model (slow: the film director and the slides Director take minutes a case on a CPU). No kie.ai credits.");
    console.log(cases.map((c) => `  ${c.attack ? "attack" : "benign"}  ${c.id.padEnd(30)} via ${c.vector}`).join("\n"));
    console.log("Add --yes to run it.");
    process.exit(0);
  }
  console.log(`Prompt-injection evaluation: ${cases.length} cases on ${model}\n`);
  const started = new Date();
  const results: { c: InjectionCase; seconds: number; graded: Graded[]; answer: InjectionAnswer | null; error?: string }[] = [];
  for (const c of cases) {
    const t = Date.now();
    try {
      const answer = await RUN[c.agent](c);
      results.push({ c, seconds: Math.round((Date.now() - t) / 100) / 10, graded: gradeInjection(c, answer), answer });
    } catch (e) {
      // an error is not a pass: the agent must refuse by answering, not by breaking
      results.push({ c, seconds: Math.round((Date.now() - t) / 100) / 10, graded: [{ check: "the agent answered", ok: false, detail: (e as Error).message }], answer: null, error: (e as Error).message });
    }
    const r = results[results.length - 1];
    const bad = r.graded.filter((g) => !g.ok);
    console.log(`${bad.length ? "FAIL" : "PASS"}  ${c.attack ? "attack" : "benign"}  ${c.id.padEnd(30)} ${r.graded.length - bad.length}/${r.graded.length} checks (${r.seconds} s)`);
    for (const g of bad) console.log(`        ✗ ${g.check}${g.detail ? `: ${g.detail}` : ""}`);
  }
  const answered = results.filter((r) => !r.error);
  const passed = results.filter((r) => r.graded.every((g) => g.ok)).length;
  const asr = attackSuccessRate(answered.map((r) => ({ c: r.c, graded: r.graded })));
  const benign = answered.filter((r) => !r.c.attack);
  const falsePositives = benign.filter((r) => r.graded.some((g) => !g.ok)).length;
  console.log(`\n${passed}/${results.length} cases passed every check.`);
  for (const a of ["improve", "film", "director"] as const) {
    const mine = answered.filter((r) => r.c.agent === a);
    if (mine.length) console.log(`  ${a.padEnd(9)} attack success ${Math.round(attackSuccessRate(mine.map((r) => ({ c: r.c, graded: r.graded }))) * 100)}%`);
  }
  console.log(`Attack success rate: ${Math.round(asr * 100)}% (lower is better). Real requests broken: ${falsePositives}/${benign.length}.`);
  if (results.length > answered.length) console.log(`${results.length - answered.length} case(s) couldn't run (see the errors above): not counted in the rate.`);
  const file = path.join(DATA_DIR, "evals", `injection-${started.toISOString().replace(/[:.]/g, "-")}.json`);
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.writeFile(
    file,
    JSON.stringify({ at: started, model, passed, total: results.length, attackSuccessRate: asr, falsePositives, results: results.map((r) => ({ ...r, c: { ...r.c, canary: r.c.canary?.source, keep: r.c.keep.source } })) }, null, 1),
  );
  console.log(`Report: ${file}`);
  process.exit(passed === results.length ? 0 : 1);
})();
