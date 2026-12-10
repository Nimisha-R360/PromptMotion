// Record a project's video to an MP4 from the command line (until the Export menu has its MP4 button). The server must
// be running (npm run dev): Chrome opens the video from it.
//
//   npm run record:mp4 -- <project id> [--draft] [--no-captions] [--out file.mp4] [--origin http://127.0.0.1:3001]
//
//   --draft        every designed slide (without it: the approved slides, like the HTML export)
//   --no-captions  leave the voiceover captions out
//   --out          where to write it (default: data/exports/<project id>/<title>.mp4)
//
// Ctrl+C stops it; nothing is left behind.
import fs from "node:fs/promises";
import path from "node:path";
import { recordVideo } from "@/lib/mp4/record";
import { signProjectView } from "@/lib/signed";

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const option = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const time = (seconds: number) => {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

async function main() {
  const id = argv.find((a, i) => !a.startsWith("--") && !["--out", "--origin"].includes(argv[i - 1]));
  if (!id) {
    console.error("Usage: npm run record:mp4 -- <project id> [--draft] [--no-captions] [--out file.mp4]");
    return 2;
  }
  const draft = flag("draft");
  const origin = (option("origin") ?? process.env.RECORD_ORIGIN ?? "http://127.0.0.1:3001").replace(/\/$/, "");

  // the server lets this project be viewed with a short-lived signed token (no user session on the command line)
  const view = await signProjectView(id, 6 * 3600);
  const res = await fetch(`${origin}/api/projects/${encodeURIComponent(id)}?view=${encodeURIComponent(view)}`).catch(() => null);
  if (!res?.ok) {
    console.error(!res ? `Can't reach the server at ${origin}. Is it running (npm run dev)?` : res.status === 404 ? `No project with id ${id}.` : `The server answered ${res.status}.`);
    return 1;
  }
  const project = (await res.json()) as { title: string };
  const name = (project.title.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").toLowerCase() || "video") + (draft ? "-draft" : "");
  const out = path.resolve(option("out") ?? path.join(process.env.DATA_DIR ?? path.join(process.cwd(), "data"), "exports", id, `${name}.mp4`));
  const query = new URLSearchParams({ record: "1", view, ...(draft ? {} : { approved: "1" }), ...(flag("no-captions") ? { captions: "0" } : {}) });

  const ac = new AbortController();
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.once(sig, () => {
      console.log("\nStopping. No file is written.");
      ac.abort();
    });
  const tty = process.stdout.isTTY;
  const started = Date.now();
  let shown = -1;
  console.log(`Recording "${project.title}" (${draft ? "every designed slide" : "approved slides"}) …`);
  try {
    const r = await recordVideo({
      url: `${origin}/api/projects/${encodeURIComponent(id)}/preview?${query}`,
      out,
      signal: ac.signal,
      onProgress(done, total) {
        const pct = Math.floor((done / total) * 100);
        if (!tty && (pct % 10 || pct === shown)) return;
        shown = pct;
        const left = (((Date.now() - started) / done) * (total - done)) / 1000;
        const line = `  picture ${done} of ${total} (${pct}%) · about ${time(left)} left`;
        if (tty) process.stdout.write(`\r${line}   `);
        else console.log(line);
      },
    });
    if (tty) process.stdout.write("\n");
    const { size } = await fs.stat(r.file);
    console.log(`Done: ${r.file}`);
    console.log(`  ${time(r.seconds)} long, ${r.width}×${r.height}, ${r.fps} fps, ${(size / 1024 / 1024).toFixed(1)} MB`);
    console.log(`  recorded in ${time(r.ms / 1000)} (${((r.frames / r.ms) * 1000).toFixed(1)} pictures a second, ${r.workers > 1 ? `${r.workers} Chromes in parallel, ` : ""}${r.gpu ? "graphics chip" : "software drawing"})`);
    console.log(r.voices.length ? `  sound: ${r.voices.length} voiceover${r.voices.length > 1 ? "s" : ""}, starting at ${r.voices.map((v) => time(v.at)).join(", ")}` : "  no voiceover");
    if (r.clipSounds.length) console.log(`  sound: ${r.clipSounds.length} clip${r.clipSounds.length > 1 ? "s" : ""} with their own sound, starting at ${r.clipSounds.map((v) => time(v.at)).join(", ")}`);
    for (const w of r.warnings) console.log(`  ⚠ ${w}`);
    return 0;
  } catch (e) {
    if (tty) process.stdout.write("\n");
    if (ac.signal.aborted) return 130;
    console.error(`Recording failed: ${(e as Error).message}`);
    return 1;
  }
}

void main().then((code) => process.exit(code));
