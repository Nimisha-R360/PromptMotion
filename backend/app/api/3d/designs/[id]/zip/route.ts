import { PassThrough, Readable } from "node:stream";
import { buildZip } from "@/lib/studio3d/build";
import { signedIn } from "@/lib/studio3d/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const maxDuration = 600;
type Ctx = { params: Promise<{ id: string }> };

/** Download the design as a web build (.zip) that runs on any static web host. */
export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  return signedIn(
    req,
    async (user) => {
      const { name, stream } = await buildZip(user.id, id);
      const out = new PassThrough();
      stream.on("error", (e) => out.destroy(e as Error)).pipe(out);
      return new Response(Readable.toWeb(out) as ReadableStream, { headers: { "content-type": "application/zip", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" } });
    },
    { what: "zip", perMinute: 6 },
  );
}
