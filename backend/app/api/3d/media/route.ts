import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { signedIn } from "@/lib/studio3d/http";
import { resumeJobs } from "@/lib/studio3d/make";
import { listMedia, uploadPart } from "@/lib/studio3d/media";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const maxDuration = 300;

/** The user's own files for 3D Studio, newest first, with what is being made now. */
export async function GET(req: Request) {
  return signedIn(req, async (user) => {
    await resumeJobs();
    return NextResponse.json({ data: await listMedia(user.id) });
  });
}

/** One part of an upload (multipart: upload, index, total, name, designId?, part). The last part answers with the new file. */
export async function POST(req: Request) {
  return signedIn(
    req,
    async (user) => {
      const f = await req.formData().catch(() => null);
      const part = f?.get("part");
      const [upload, index, total] = [String(f?.get("upload") ?? ""), Number(f?.get("index")), Number(f?.get("total"))];
      if (!(part instanceof File) || !/^[a-z0-9]{8,40}$/i.test(upload) || !Number.isInteger(index) || !Number.isInteger(total) || index < 0 || index >= total || total > 100)
        return apiError(400, "invalid_body", "Expected one part of a file.");
      const media = await uploadPart(user.id, { upload, index, total, name: String(f?.get("name") ?? ""), designId: String(f?.get("designId") ?? "") || null, part: Buffer.from(await part.arrayBuffer()) });
      return NextResponse.json({ media }, { status: media ? 201 : 200 });
    },
    { what: "upload", perMinute: 240 },
  );
}
