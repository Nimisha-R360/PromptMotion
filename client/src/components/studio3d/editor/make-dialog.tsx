import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { studio3dApi } from "@/lib/studio3d-api";
import { DEFAULT_MAKE, MAKE_IMAGE_MODELS, MAKE_VIDEO_MODELS, MODEL_DETAILS, clipLengths, estimateMake, usesImage, type MakeOptions } from "@backend/lib/studio3d/kie-options";
import { MAKE, type Make } from "@backend/lib/studio3d/scene-types";
import { Check, Choice } from "./fields";
import type { MakeRequest } from "./make-context";
import { useEditor, useEditorStore } from "./state";

/** 3D Studio · make a texture, a 3D object or a clip with AI. Nothing is made before the user has seen the cost and said yes. */

const KINDS: Record<Make, { label: string; title: string; about: string; hint: string }> = {
  texture: { label: "Texture", title: "Make a texture", about: "A picture for an object's surface.", hint: "Old red brick wall with light mortar" },
  model: { label: "3D object", title: "Make a 3D object", about: "A picture is made first, then a 3D model from it. It takes a few minutes.", hint: "A worn leather armchair" },
  video: { label: "Clip on a surface", title: "Make a clip", about: "A video that plays on an object, like a screen.", hint: "Waves rolling onto a beach, seen from above" },
  cinematic: { label: "Cinematic", title: "Make a cinematic", about: "A clip that starts from what the view shows now. You find it in My files.", hint: "The camera flies slowly towards the entrance at golden hour" },
};

const KEPT = "studio3d.make";
function remembered(): MakeOptions {
  try {
    const o = { ...DEFAULT_MAKE, ...(JSON.parse(localStorage.getItem(KEPT) ?? "{}") as Partial<MakeOptions>) };
    if (!MAKE_IMAGE_MODELS.some((m) => m.id === o.imageModel)) o.imageModel = DEFAULT_MAKE.imageModel;
    if (!MAKE_VIDEO_MODELS.some((m) => m.id === o.videoModel)) o.videoModel = DEFAULT_MAKE.videoModel;
    return o;
  } catch {
    return DEFAULT_MAKE;
  }
}
/** textures that repeat: several tiles on a large surface (media id → yes) */
export const seamlessMade = new Set<string>();

export function MakeDialog({ request, onClose }: { request: MakeRequest; onClose: () => void }) {
  const store = useEditorStore();
  const objects = useEditor((e) => e.scene.objects);
  const picked = useEditor((e) => e.picked);
  const surfaces = objects.filter((o) => o.components.mesh && o.components.mesh.shape !== "model");
  const [make, setMake] = useState<Make>(request.make);
  const [prompt, setPrompt] = useState(request.prompt ?? "");
  const [target, setTarget] = useState(() => surfaces.find((o) => o.id === (request.target ?? picked[0]))?.id ?? "");
  // a 3D object only takes an object's place when that was asked for, never just because something is selected
  const solids = objects.filter((o) => o.components.mesh);
  const [replaces, setReplaces] = useState(() => (request.make === "model" && solids.find((o) => o.id === request.target)?.id) || "");
  const [options, setOptions] = useState(remembered);
  const [busy, setBusy] = useState(false);
  const kind = KINDS[make];
  const lengths = clipLengths(options.videoModel);
  const o = { ...options, seconds: lengths.includes(options.seconds) ? options.seconds : (lengths.at(-1) ?? options.seconds) };
  const cost = estimateMake(make, o);
  const onSurface = make === "texture" || make === "video";
  const put = (set: Partial<MakeOptions>) => setOptions((was) => ({ ...was, ...set }));

  const start = async () => {
    setBusy(true);
    try {
      const { design, view, flush, setMedia } = store.getState();
      await flush();
      const media = await studio3dApi.make(design.id, { make, prompt: prompt.trim(), target: (onSurface ? target : make === "model" ? replaces : "") || undefined, options: o, credits: cost ?? -1, frame: make === "cinematic" ? view?.capture() : undefined });
      localStorage.setItem(KEPT, JSON.stringify(o));
      if (make === "texture" && o.seamless) seamlessMade.add(media.id);
      setMedia((m) => [media, ...m]);
      toast.success("Started. You can go on working; it shows up when it's done.");
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{kind.title}</DialogTitle>
          <DialogDescription>{kind.about}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <Choice label="What" value={make} options={MAKE.map((v) => ({ value: v, label: KINDS[v].label }))} onChange={(v) => setMake(v as Make)} />
          <Textarea aria-label="Describe it" autoFocus placeholder={kind.hint} value={prompt} maxLength={1500} onChange={(e) => setPrompt(e.target.value)} className="min-h-20" />
          {onSurface && <Choice label="Put it on" value={target} options={[{ value: "", label: "Nothing yet (keep in My files)" }, ...surfaces.map((x) => ({ value: x.id, label: x.name }))]} onChange={setTarget} />}
          {make === "model" && <Choice label="Takes the place of" value={replaces} options={[{ value: "", label: "Nothing (add it to the scene)" }, ...solids.map((x) => ({ value: x.id, label: x.name }))]} onChange={setReplaces} />}
          {usesImage(make) && <Choice label="Image model" value={o.imageModel} options={MAKE_IMAGE_MODELS.map((m) => ({ value: m.id, label: m.name }))} onChange={(imageModel) => put({ imageModel })} />}
          {!usesImage(make) && (
            <>
              <Choice label="Video model" value={o.videoModel} options={MAKE_VIDEO_MODELS.map((m) => ({ value: m.id, label: m.name }))} onChange={(videoModel) => put({ videoModel })} />
              <Choice label="Length" value={String(o.seconds)} options={lengths.map((s) => ({ value: String(s), label: `${s} seconds` }))} onChange={(s) => put({ seconds: Number(s) })} />
            </>
          )}
          {make === "model" && <Choice label="Detail" value={o.detail} options={MODEL_DETAILS.map((d) => ({ value: d.id, label: d.name }))} onChange={(d) => put({ detail: d as MakeOptions["detail"] })} />}
          {make === "texture" && <Check label="Repeats without visible edges (off: one whole picture)" checked={o.seamless} onChange={(seamless) => put({ seamless })} />}
          <p className="rounded-lg bg-muted px-3 py-2 text-sm">
            {cost === null ? "The price of this model isn't known. It will use kie.ai credits." : `This uses about ${cost} kie.ai credits.`}
          </p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={start} disabled={busy || prompt.trim().length < 3}>
            {busy && <Loader2 className="animate-spin" />}
            {cost === null ? "Make it" : `Make it for about ${cost} credits`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
