import { NextResponse } from "next/server";
import { requireUser } from "@/lib/access";
import path from "node:path";
import { apiError } from "@/lib/api";
import { addMessage, createProject, getProject, replaceSlides } from "@/lib/data/projects";
import { parseUpload, SUPPORTED } from "@/lib/parsers";
import { MediaRejectedError, mediaMime, safeMedia, saveAsset } from "@/lib/assets";
import { checkDocument, FileRejected } from "@/lib/file-check";
import type { SlideBrief } from "@/lib/types";
import { blockedReason, slideWords } from "@agents/moderation";

export const runtime = "nodejs";

/** A deck's slide image: one that is not a real image is left out (the slide keeps its text) instead of failing the upload. */
async function saveDeckImage(projectId: string, data: Buffer, mime: string): Promise<string | undefined> {
  try {
    return await saveAsset(projectId, data, mime);
  } catch (e) {
    if (e instanceof MediaRejectedError) return undefined;
    throw e;
  }
}

const MAX_BYTES = 40 * 1024 * 1024;

/** Upload mode: slides (pptx / pdf / md / txt / images) → project whose outline = the uploaded slides. */
export async function POST(req: Request) {
  // every new project has an owner
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const form = await req.formData().catch(() => null);
  if (!form) return apiError(400, "invalid_body", "Expected multipart/form-data");
  const files = form.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
  if (!files.length) return apiError(400, "no_files", "Attach a file");
  if (files.reduce((n, f) => n + f.size, 0) > MAX_BYTES) return apiError(413, "too_large", "Upload is larger than 40 MB");

  // Images / video clips WITH a request: a new prompt-mode video whose slides present the files, written from the
  // request (the client then runs the Director agent, which plans the outline around the media).
  const instructions = String(form.get("instructions") ?? "").trim().slice(0, 2000);
  const allMedia = files.every((f) => mediaMime(f.name));
  const hasVideo = files.some((f) => mediaMime(f.name)?.startsWith("video/"));
  if (allMedia && (instructions || hasVideo)) {
    if (instructions.length < 3) return apiError(400, "need_prompt", "Type what the video should be about, then attach the clips");
    const blocked = await blockedReason(instructions, "request");
    if (blocked) return apiError(422, "content_blocked", blocked);
    // check every file's real contents before creating anything (SVGs come back as PNG)
    const checked: { data: Buffer; mime: string; name: string }[] = [];
    for (const f of files.slice(0, 20)) {
      try {
        checked.push({ ...(await safeMedia(Buffer.from(await f.arrayBuffer()), mediaMime(f.name)!)), name: f.name });
      } catch (e) {
        if (e instanceof MediaRejectedError) return apiError(400, "unsupported", `Unsupported file: ${f.name} (${e.message}).`);
        throw e;
      }
    }
    const title = instructions.split(/[.\n!?]/)[0].slice(0, 70) || "Untitled video";
    const id = await createProject({ title, mode: "prompt", prompt: instructions, stage: "outline", userId: user.id });
    const media: string[] = [];
    // sequential: keeps the files in the order they were attached
    for (const f of checked) media.push(await saveAsset(id, f.data, f.mime, f.name));
    await addMessage(id, "user", "text", instructions, { media });
    return NextResponse.json(await getProject(id), { status: 201 });
  }
  const bad = files.find((f) => !SUPPORTED.includes(path.extname(f.name).toLowerCase()));
  if (bad) return apiError(400, "unsupported", `Unsupported file: ${bad.name}. Supported: ${SUPPORTED.join(" ")}`);

  const read = await Promise.all(files.map(async (f) => ({ name: f.name, data: Buffer.from(await f.arrayBuffer()) })));
  // what each document really is, and that a .pptx doesn't unpack to far more than its size (pictures are checked when kept)
  for (const f of read) {
    if (mediaMime(f.name)) continue;
    try {
      await checkDocument(f.name, f.data);
    } catch (e) {
      if (e instanceof FileRejected) return apiError(400, "unsupported", `${f.name} can't be used: ${e.message}.`);
      throw e;
    }
  }
  let deck;
  try {
    deck = await parseUpload(read);
  } catch (e) {
    console.error("[upload]", e);
    return apiError(422, "parse_failed", `Could not read the file: ${(e as Error).message}`);
  }
  if (!deck.slides.length) return apiError(422, "empty", "No slides with content were found in the upload");
  // content safety: the deck's own words become the slides, so they are checked with the instructions
  const blocked = await blockedReason([instructions, deck.title, ...deck.slides.slice(0, 40).map((s) => slideWords(null, s.brief))].join("\n"), "request");
  if (blocked) return apiError(422, "content_blocked", blocked);

  const sourceName = files.map((f) => f.name).join(", ").slice(0, 200);
  const id = await createProject({ title: deck.title, mode: "upload", prompt: instructions, stage: "outline_review", sourceName, userId: user.id });
  const briefs: SlideBrief[] = [];
  // sequential: keeps the slides' images in upload order
  for (const s of deck.slides.slice(0, 40)) briefs.push({ ...s.brief, locked: true, image: s.image ? await saveDeckImage(id, s.image.data, s.image.mime) : undefined });
  await replaceSlides(id, briefs);
  await addMessage(id, "user", "text", `Uploaded ${sourceName}${instructions ? `\n\n${instructions}` : ""}`);
  await addMessage(id, "assistant", "outline", `I found **${briefs.length} slides** in ${sourceName}. I'll keep your content and design each slide with animated components. Approve to start with slide 1.`, {
    slides: briefs.map((b) => ({ title: b.title, goal: [b.subtitle, ...(b.bullets ?? [])].filter(Boolean).join(" · ").slice(0, 140) || (b.image ? "Image slide" : ""), layout: undefined })),
    usedLlm: false,
  });
  return NextResponse.json(await getProject(id), { status: 201 });
}
