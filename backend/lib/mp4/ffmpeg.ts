import "server-only";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { once } from "node:events";
import type { Readable, Writable } from "node:stream";

/** ffmpeg for the MP4 export: FFMPEG_PATH, or `ffmpeg` on the PATH (with libx264). */
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";

let checked: Promise<void> | undefined;
/** ffmpeg is there and can make H.264 (checked once) */
export function checkFfmpeg() {
  checked ??= new Promise<void>((resolve, reject) => {
    const p = spawn(FFMPEG, ["-hide_banner", "-encoders"], { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("error", () => reject(new Error("ffmpeg isn't installed. On Ubuntu: sudo apt install ffmpeg (or set FFMPEG_PATH).")));
    p.on("close", () => (/\blibx264\b/.test(out) ? resolve() : reject(new Error("This ffmpeg can't make H.264 video (libx264 is missing). Install the full one: sudo apt install ffmpeg."))));
  }).catch((e) => {
    checked = undefined;
    throw e;
  });
  return checked;
}

/** start ffmpeg with `args` (quiet, overwriting its output); `cwd`: where relative paths (e.g. a subtitles file) are */
export const ffmpeg = (args: string[], opts: { cwd?: string } = {}) => new Ffmpeg(["-hide_banner", "-loglevel", "error", "-y", ...args], opts);

/** an ffmpeg run: write() feeds its input, finish() waits for it to end */
export class Ffmpeg {
  private readonly proc: ChildProcessByStdio<Writable, null, Readable>;
  private readonly exited: Promise<number | null>;
  private log = "";
  private error?: Error;
  private ended = false;

  constructor(args: string[], opts: { cwd?: string } = {}) {
    this.proc = spawn(FFMPEG, args, { stdio: ["pipe", "ignore", "pipe"], cwd: opts.cwd });
    this.proc.stderr.on("data", (d) => (this.log = (this.log + d).slice(-2000)));
    this.proc.stdin.on("error", (e) => (this.error ??= e));
    this.exited = new Promise((resolve) => {
      this.proc.on("error", (e) => {
        this.error ??= e;
        this.ended = true;
        resolve(null);
      });
      this.proc.on("close", (code) => {
        this.ended = true;
        resolve(code);
      });
    });
  }

  private failure(code?: number | null) {
    const why = this.log.trim().split("\n").slice(-3).join(" ") || this.error?.message || `exit code ${code}`;
    return new Error(`ffmpeg stopped: ${why}`);
  }

  async write(data: Buffer) {
    if (this.error || this.ended) throw this.failure(this.proc.exitCode);
    // ffmpeg is behind: wait until it has caught up (or stopped)
    if (!this.proc.stdin.write(data)) await Promise.race([once(this.proc.stdin, "drain").catch(() => {}), this.exited]);
  }

  async finish() {
    this.proc.stdin.end();
    const code = await this.exited;
    if (code !== 0) throw this.failure(code);
  }

  kill() {
    if (!this.ended) this.proc.kill("SIGKILL");
  }
}
