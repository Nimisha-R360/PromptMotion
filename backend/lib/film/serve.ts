import "server-only";
import fs from "node:fs";
import { Readable } from "node:stream";

/**
 * Send a film's file (picture, clip, voice, finished film). Answers byte ranges, so a video can jump to any moment
 * without downloading it all. Files made by models are never run as part of the app (sandboxed, no sniffing).
 */
export async function serveFile(req: Request, file: string, mime: string, name: string, download = false): Promise<Response> {
  const size = (await fs.promises.stat(file)).size;
  const headers = {
    "content-type": mime,
    "cache-control": "private, max-age=3600",
    "accept-ranges": "bytes",
    "content-security-policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
    "x-content-type-options": "nosniff",
    "content-disposition": `${download ? "attachment" : "inline"}; filename="${name.replace(/[^\w.-]/g, "_")}"`,
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range")?.trim() ?? "");
  if (!range || (!range[1] && !range[2])) return new Response(Readable.toWeb(fs.createReadStream(file)) as ReadableStream, { headers: { ...headers, "content-length": String(size) } });
  let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = Math.min(range[1] && range[2] ? Number(range[2]) : size - 1, size - 1);
  if (!(start <= end) || start >= size) return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${size}` } });
  start = Math.max(0, start);
  const length = end - start + 1;
  const buf = Buffer.alloc(length);
  const fh = await fs.promises.open(file, "r");
  try {
    await fh.read(buf, 0, length, start);
  } finally {
    await fh.close();
  }
  return new Response(buf, { status: 206, headers: { ...headers, "content-length": String(length), "content-range": `bytes ${start}-${end}/${size}` } });
}
