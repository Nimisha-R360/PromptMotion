import { useRef, useState } from "react";
import { ImagePlus, Loader2, Music, Plus, Save, Trash2, Upload, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { brandApi, brandAssetUrl, type BrandAssetKind } from "@/lib/brand-api";
import { BRAND_LIMITS, type BrandKit } from "@backend/lib/brand-types";

/**
 * The team's brand kit, opened from an AI video: what the brand is and who it's for (the director reads it, so it
 * doesn't invent a product), its colours and logo (the end screen), real screenshots of its app (shown instead of
 * made-up screens) and music the team may use. One kit for the whole team; every change is saved straight away.
 */
export function BrandKitSheet({ open, onOpenChange, brand, onChange }: { open: boolean; onOpenChange: (v: boolean) => void; brand: BrandKit | null; onChange: (b: BrandKit) => void }) {
  const act = async (call: () => Promise<BrandKit>) => {
    try {
      onChange(await call());
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-[min(36rem,100vw)] gap-0 overflow-y-auto sm:max-w-none">
        <SheetHeader>
          <SheetTitle>Brand kit</SheetTitle>
          <SheetDescription>
            One kit for the whole team. The director reads it before writing every video, and the finished video uses your logo, colours, app screens and music. Nothing here costs credits.
          </SheetDescription>
        </SheetHeader>
        {!brand ? (
          <div className="flex justify-center p-8 text-muted-foreground">
            <Loader2 className="animate-spin" />
          </div>
        ) : (
          <div className="flex flex-col gap-5 px-4 pb-6">
            {/* the form starts from the saved kit each time the panel opens, and again after a save */}
            <KitForm key={brand.updatedAt ?? "new"} brand={brand} onChange={onChange} />

            <section className="flex flex-col gap-2 border-t pt-4">
              <h3 className="text-sm font-medium">Logo</h3>
              <p className="text-xs text-muted-foreground">Shown on the end screen. A PNG with a see-through background looks best.</p>
              <div className="flex items-center gap-3">
                {brand.logo ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={brandAssetUrl(brand.logo)} alt="Logo" className="h-14 max-w-48 rounded border bg-[repeating-conic-gradient(#ddd_0_25%,transparent_0_50%)] bg-[length:12px_12px] object-contain p-1" />
                ) : (
                  <span className="text-sm text-muted-foreground">No logo yet.</span>
                )}
                <FileButton kind="logo" label={brand.logo ? "Replace" : "Upload logo"} onFile={(f) => act(() => brandApi.add("logo", f))} />
                {brand.logo && (
                  <Button size="sm" variant="ghost" onClick={() => void act(() => brandApi.remove(brand.logo!))}>
                    <Trash2 /> Remove
                  </Button>
                )}
              </div>
            </section>

            <Screens brand={brand} act={act} />
            <Tracks brand={brand} act={act} />
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

/** the brand's name, what it does, who it's for and its colours (saved together) */
function KitForm({ brand, onChange }: { brand: BrandKit; onChange: (b: BrandKit) => void }) {
  const [name, setName] = useState(brand.name);
  const [about, setAbout] = useState(brand.about);
  const [audience, setAudience] = useState(brand.audience);
  const [colors, setColors] = useState<string[]>(brand.colors);
  const [saving, setSaving] = useState(false);
  const changed = name !== brand.name || about !== brand.about || audience !== brand.audience || colors.join() !== brand.colors.join();
  const save = async () => {
    setSaving(true);
    try {
      onChange(await brandApi.update({ name, about, audience, colors }));
      toast.success("Brand kit saved. New plans use it.");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className="flex flex-col gap-3">
      <Field label="Brand name">
        <Input value={name} maxLength={BRAND_LIMITS.name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Rewardly" />
      </Field>
      <Field label="What it is and what it does" hint="The director uses only this, and what you tell it, about your product. It never makes up features or offers.">
        <Textarea
          value={about}
          maxLength={BRAND_LIMITS.about}
          rows={4}
          onChange={(e) => setAbout(e.target.value)}
          placeholder="e.g. A rewards app for credit card customers: members earn points on every card purchase and redeem them for flights, hotels and gift vouchers."
        />
      </Field>
      <Field label="Who the videos are for">
        <Input value={audience} maxLength={BRAND_LIMITS.audience} onChange={(e) => setAudience(e.target.value)} placeholder="e.g. Working adults in India, 25 to 45" />
      </Field>
      <Field label="Colours" hint="The first is the main one: the end screen and the box behind on-screen words use it.">
        <div className="flex flex-wrap items-center gap-2">
          {colors.map((c, i) => (
            <span key={i} className="flex items-center gap-1 rounded-md border p-1 pr-0.5">
              <input type="color" value={c} onChange={(e) => setColors(colors.map((x, j) => (j === i ? e.target.value.toUpperCase() : x)))} className="size-7 cursor-pointer rounded border-0 bg-transparent p-0" aria-label={`Colour ${i + 1}`} />
              <span className="font-mono text-xs">{c}</span>
              <Button size="icon-xs" variant="ghost" onClick={() => setColors(colors.filter((_, j) => j !== i))} aria-label={`Remove colour ${i + 1}`}>
                <X />
              </Button>
            </span>
          ))}
          {colors.length < BRAND_LIMITS.colors && (
            <Button size="sm" variant="outline" onClick={() => setColors([...colors, "#1A73E8"])}>
              <Plus /> Add colour
            </Button>
          )}
        </div>
      </Field>
      <Button className="self-start" disabled={!changed || saving} onClick={() => void save()}>
        {saving ? <Loader2 className="animate-spin" /> : <Save />} Save
      </Button>
    </section>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="font-medium">{label}</span>
      {children}
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
}

/** real screenshots of the app: shown full-screen in videos instead of a made-up screen */
function Screens({ brand, act }: { brand: BrandKit; act: (call: () => Promise<BrandKit>) => Promise<void> }) {
  const [note, setNote] = useState("");
  return (
    <section className="flex flex-col gap-2 border-t pt-4">
      <h3 className="text-sm font-medium">App screens</h3>
      <p className="text-xs text-muted-foreground">
        Real screenshots of your app. How-to and app videos show these instead of made-up screens (free: nothing is made). Say what each one shows, so the director picks the right one.
      </p>
      <ul className="flex flex-col gap-2">
        {brand.screens.map((s) => (
          <li key={s.id} className="flex items-start gap-2 rounded-lg border p-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={brandAssetUrl(s.id)} alt="" className="h-20 w-12 shrink-0 rounded border object-cover object-top" />
            <NoteInput key={s.note} value={s.note} onSave={(v) => act(() => brandApi.note(s.id, v))} />
            <Button size="icon-xs" variant="ghost" onClick={() => void act(() => brandApi.remove(s.id))} aria-label="Remove this screen">
              <Trash2 />
            </Button>
          </li>
        ))}
      </ul>
      {brand.screens.length < BRAND_LIMITS.screens && (
        <div className="flex items-center gap-2">
          <Input value={note} maxLength={BRAND_LIMITS.note} onChange={(e) => setNote(e.target.value)} placeholder="What it shows, e.g. “Rewards home: points balance and offers”" />
          <FileButton
            kind="screen"
            label="Add"
            disabled={note.trim().length < 3}
            title={note.trim().length < 3 ? "First say what the screen shows" : undefined}
            onFile={async (f) => {
              await act(() => brandApi.add("screen", f, note.trim()));
              setNote("");
            }}
          />
        </div>
      )}
    </section>
  );
}

/** music tracks the team may use: one plays quietly under each video */
function Tracks({ brand, act }: { brand: BrandKit; act: (call: () => Promise<BrandKit>) => Promise<void> }) {
  return (
    <section className="flex flex-col gap-2 border-t pt-4">
      <h3 className="text-sm font-medium">Music</h3>
      <p className="text-xs text-muted-foreground">Plays quietly under the narration. Add only music the team owns or has a licence for. New videos use the first track; each video can pick another, or none.</p>
      <ul className="flex flex-col gap-2">
        {brand.music.map((t) => (
          <li key={t.id} className="flex flex-col gap-1.5 rounded-lg border p-2">
            <div className="flex items-center gap-2">
              <Music className="size-4 shrink-0 text-primary" />
              <NoteInput key={t.name} value={t.name} onSave={(v) => act(() => brandApi.note(t.id, v))} />
              {t.seconds && <span className="shrink-0 text-xs text-muted-foreground">{Math.round(t.seconds)} s</span>}
              <Button size="icon-xs" variant="ghost" onClick={() => void act(() => brandApi.remove(t.id))} aria-label="Remove this track">
                <Trash2 />
              </Button>
            </div>
            <audio src={brandAssetUrl(t.id)} controls preload="none" className="h-8 w-full" />
          </li>
        ))}
      </ul>
      {brand.music.length < BRAND_LIMITS.music && <FileButton kind="music" label="Add music" onFile={(f) => act(() => brandApi.add("music", f))} />}
    </section>
  );
}

/** a screen's description or a track's name, saved when it loses focus */
function NoteInput({ value, onSave }: { value: string; onSave: (v: string) => Promise<void> }) {
  const [v, setV] = useState(value);
  return (
    <Input
      value={v}
      maxLength={BRAND_LIMITS.note}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => {
        if (v.trim() && v.trim() !== value) void onSave(v.trim());
        else setV(value);
      }}
      className="h-8 text-sm"
    />
  );
}

const ACCEPT: Record<BrandAssetKind, string> = { logo: "image/png,image/jpeg,image/webp", screen: "image/png,image/jpeg,image/webp", music: "audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,audio/ogg,.mp3,.m4a,.wav,.ogg" };

function FileButton({ kind, label, onFile, disabled, title }: { kind: BrandAssetKind; label: string; onFile: (f: File) => Promise<void>; disabled?: boolean; title?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Button size="sm" variant="outline" className="shrink-0 self-start" disabled={busy || disabled} title={title} onClick={() => input.current?.click()}>
        {busy ? <Loader2 className="animate-spin" /> : kind === "music" ? <Upload /> : <ImagePlus />} {label}
      </Button>
      <input
        ref={input}
        type="file"
        accept={ACCEPT[kind]}
        hidden
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          setBusy(true);
          try {
            await onFile(file);
          } finally {
            setBusy(false);
          }
        }}
      />
    </>
  );
}
