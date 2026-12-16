// Uploaded files: what each check lets through and what it refuses, with real files made here (pictures, clips and
// sound with ffmpeg; a .pptx as a small zip).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { checkAudio, checkDocument, checkImage, checkVideo, FileRejected, PHOTO, sniffFile } from "@backend/lib/file-check";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "file-check-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

/** a file ffmpeg makes from its own test sources */
function ffmpeg(name: string, args: string[]): Buffer {
  const out = path.join(tmp, name);
  execFileSync("ffmpeg", ["-v", "error", "-y", ...args, out]);
  return fs.readFileSync(out);
}

let n = 0;
/** a still picture of grey noise (noise, so a JPG is big enough to cut off part way) */
const picture = (ext: string, w: number, h: number) =>
  ffmpeg(`pic-${n++}.${ext}`, ["-f", "lavfi", "-i", `color=c=gray:s=${w}x${h}`, "-vf", "noise=alls=60:allf=t", "-frames:v", "1", ...(ext === "png" ? ["-pix_fmt", "rgb24"] : [])]);

/** a PNG whose header says it's `w` × `h` (nothing behind it): what a "pixel bomb" looks like to the size check */
function pngHeader(w: number, h: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(Buffer.alloc(0))), chunk("IEND", Buffer.alloc(0))]);
}

/** a zip with the files stored as they are */
function zip(files: Record<string, Buffer | string>): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const n = Buffer.from(name);
    const crc = zlib.crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(n.length, 26);
    local.push(head, n, data);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(data.length, 20);
    dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(n.length, 28);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, end]);
}

const refused = async (work: Promise<unknown>, says: RegExp) => {
  await assert.rejects(work, (e: unknown) => e instanceof FileRejected && says.test(e.message));
};

test("what a file is comes from its first bytes, not its name", async () => {
  assert.equal(sniffFile(picture("png", 40, 40))?.mime, "image/png");
  assert.equal(sniffFile(picture("jpg", 40, 40))?.mime, "image/jpeg");
  assert.equal(sniffFile(picture("webp", 40, 40))?.mime, "image/webp");
  assert.equal(sniffFile(Buffer.from("just some words, not a picture")), null);
});

test("pictures: a good one passes with its real type and size", async () => {
  const jpg = picture("jpg", 400, 300);
  assert.deepEqual(await checkImage(jpg), { kind: "image", mime: "image/jpeg", ext: "jpg", width: 400, height: 300 });
  assert.equal((await checkImage(picture("png", 64, 64), PHOTO)).mime, "image/png");
});

test("pictures: wrong kind, cut off, too small or a pixel bomb are refused", async () => {
  await refused(checkImage(Buffer.from("<html>not a picture</html> padding padding")), /isn't a JPG, PNG, WebP or GIF picture/);
  await refused(checkImage(picture("gif", 64, 64), PHOTO), /isn't a JPG, PNG or WebP picture/);
  const jpg = picture("jpg", 400, 300);
  await refused(checkImage(jpg.subarray(0, Math.floor(jpg.length * 0.6))), /damaged or was only partly uploaded/);
  await refused(checkImage(picture("png", 20, 20)), /too small \(20 × 20 pixels\)/);
  await refused(checkImage(pngHeader(20_000, 20_000)), /too big \(20000 × 20000 pixels\)/);
});

test("video clips: a clip that plays passes; cut off, sound only or too large are refused", async () => {
  const mp4 = ffmpeg("clip.mp4", ["-f", "lavfi", "-i", "testsrc=size=128x96:rate=10", "-t", "1", "-pix_fmt", "yuv420p"]);
  const ok = await checkVideo(mp4);
  assert.equal(ok.mime, "video/mp4");
  assert.equal(ok.width, 128);
  assert.equal(ok.height, 96);
  assert.ok(ok.seconds && Math.abs(ok.seconds - 1) < 0.2);
  await refused(checkVideo(mp4.subarray(0, Math.floor(mp4.length / 2))), /can't be opened|damaged/);
  await refused(checkVideo(ffmpeg("voice.mp4", ["-f", "lavfi", "-i", "sine=frequency=440", "-t", "1", "-c:a", "aac"])), /no picture/);
  await refused(checkVideo(mp4, { minSide: 32, maxVideoSide: 100, videoSeconds: 600 }), /too large \(128 × 96 pixels\)/);
  await refused(checkVideo(picture("png", 64, 64)), /isn't an MP4, WebM or MOV/);
});

test("music: a track that plays passes with its length; too short, too long or not sound are refused", async () => {
  const mp3 = ffmpeg("track.mp3", ["-f", "lavfi", "-i", "sine=frequency=440", "-t", "2"]);
  const ok = await checkAudio(mp3);
  assert.equal(ok.mime, "audio/mpeg");
  assert.ok(ok.seconds && Math.abs(ok.seconds - 2) < 0.2);
  // an .m4a written as a plain MP4 counts as M4A
  assert.equal((await checkAudio(ffmpeg("track.m4a", ["-f", "lavfi", "-i", "sine=frequency=440", "-t", "2", "-c:a", "aac", "-f", "mp4"]))).mime, "audio/mp4");
  await refused(checkAudio(ffmpeg("blip.mp3", ["-f", "lavfi", "-i", "sine=frequency=440", "-t", "0.3"])), /shorter than a second/);
  await refused(checkAudio(mp3, { audioSeconds: 1 }), /longer than/);
  await refused(checkAudio(picture("png", 64, 64)), /isn't an MP3, M4A, WAV or OGG file/);
});

test("documents: a real .pptx, PDF or text passes; fakes and zip bombs are refused", async () => {
  const pptx = zip({ "ppt/presentation.xml": "<p:presentation/>", "ppt/slides/slide1.xml": "<p:sld/>" });
  await checkDocument("deck.pptx", pptx);
  await refused(checkDocument("deck.pptx", Buffer.from("not a zip at all, just words")), /isn't a PowerPoint/);
  await refused(checkDocument("deck.pptx", zip({ "word/document.xml": "<w:document/>" })), /isn't a PowerPoint/);
  const bomb = zip({ "ppt/presentation.xml": "<p:presentation/>", "ppt/media/big.bin": Buffer.alloc(5000) });
  await refused(checkDocument("deck.pptx", bomb, { deckUnpacked: 1000, deckEntries: 5000 }), /unpacks to more than/);
  await checkDocument("deck.pdf", Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n"));
  await refused(checkDocument("deck.pdf", Buffer.from("<html>not a pdf</html>")), /isn't a PDF/);
  await checkDocument("notes.md", Buffer.from("# Rewards\n\nहर खरीदारी पर पॉइंट्स"));
  await refused(checkDocument("notes.txt", Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x20, 0x6f, 0x6b])), /isn't a text file/);
  await refused(checkDocument("notes.txt", Buffer.from("hello\u0000world")), /isn't a text file/);
  // a long text cut at the 1 MB mark mid-letter still counts as text
  await checkDocument("long.txt", Buffer.from("पॉइंट्स ".repeat(60_000)));
});
