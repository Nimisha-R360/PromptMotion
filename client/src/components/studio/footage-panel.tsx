import { useEffect, useRef, useState } from "react";
import { KeyRound, Loader2, Search, Shuffle, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, type StockProvider, type StockSettings } from "@/lib/api";
import type { Studio } from "@/hooks/use-studio";

const LIBRARY: Record<StockProvider, { name: string; site: string; keyHelp: string; keyPage: string }> = {
  pixabay: { name: "Pixabay", site: "https://pixabay.com/videos/", keyPage: "https://pixabay.com/api/docs/", keyHelp: "pixabay.com/api/docs" },
  pexels: { name: "Pexels", site: "https://www.pexels.com/videos/", keyPage: "https://www.pexels.com/api/", keyHelp: "pexels.com/api" },
};
/** free clips to download by hand (no key needed), then upload here */
const FREE_CLIPS = [
  { label: "pexels.com/videos", href: "https://www.pexels.com/videos/" },
  { label: "mixkit.co", href: "https://mixkit.co/free-stock-video/" },
];
/** same limit as the server (and as clips attached in the chat) */
const MAX_UPLOAD = 40 * 1024 * 1024;

/** A video file's length in seconds, read by the browser (undefined when it can't tell). */
function videoDuration(file: File): Promise<number | undefined> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    const done = (d?: number) => {
      URL.revokeObjectURL(url);
      resolve(d && Number.isFinite(d) && d > 0 ? d : undefined);
    };
    v.preload = "metadata";
    v.onloadedmetadata = () => done(v.duration);
    v.onerror = () => done();
    setTimeout(() => done(), 5000);
    v.src = url;
  });
}

/**
 * Rail → Footage: the video behind the current slide's text. Upload your own clip (works without any key), or, with
 * a free Pixabay key (or an existing Pexels key), search stock videos, Shuffle, and have new slides get one
 * automatically from the AI's keywords. Both libraries ask apps to show where the videos come from and to credit the
 * creators, which this panel does. Remount it (key) when the slide or its video changes, so the search box starts
 * from the video's words.
 */
/** `settingsOnly`: just the library key and the auto-pick switch (the ⋯ menu's dialog, e.g. on the start screen) */
export function FootagePanel({ studio, index, settingsOnly = false }: { studio: Studio; index: number; settingsOnly?: boolean }) {
  const project = studio.project;
  const slide = project?.slides[index];
  const backdrop = slide?.spec?.backdrop;
  const stock = !!backdrop && backdrop.source !== "upload";
  const from = stock ? LIBRARY[backdrop.source as StockProvider] : null;
  const [settings, setSettings] = useState<StockSettings | null>(null);
  const [words, setWords] = useState((stock ? backdrop?.query : undefined) ?? slide?.brief.footage ?? slide?.spec?.title ?? "");
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const busy = !!studio.busy || uploading;

  useEffect(() => {
    api
      .stockSettings()
      .then(setSettings)
      .catch((e) => toast.error(`Could not load the video settings: ${(e as Error).message}`));
  }, []);

  const save = async (patch: { provider?: StockProvider; apiKey?: string; auto?: boolean }) => {
    try {
      setSettings(await api.saveStockSettings(patch));
      const name = patch.provider ? LIBRARY[patch.provider].name : "";
      if (patch.apiKey !== undefined) toast.success(patch.apiKey ? `${name} key saved: new videos get stock clips automatically` : `${name} key removed`);
      else if (patch.provider) toast.success(`Searching ${name} now`);
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    }
  };

  const upload = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_UPLOAD) {
      toast.error("That video is larger than 40 MB: pick a shorter clip, or a smaller size (720p is plenty).");
      return;
    }
    setUploading(true);
    try {
      await studio.uploadBackdrop(index, file, await videoDuration(file));
    } finally {
      setUploading(false);
    }
  };

  if (!settings) return <div className="pm-shimmer m-4 h-40 rounded-lg" />;
  const src = project && backdrop?.src.startsWith("asset:") ? `/api/projects/${project.id}/media/${backdrop.src.slice(6)}` : undefined;
  const search = () => {
    if (words.trim()) void studio.findBackdrop(index, { query: words.trim() });
  };
  const link = "underline underline-offset-2 hover:text-foreground";

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="flex flex-col gap-5 p-4">
        {settingsOnly ? null : !slide?.spec ? (
          <p className="text-xs leading-snug text-muted-foreground">
            {project
              ? "Once this slide is designed, you can put a video behind it here."
              : "Open or start a video, then put a video behind its slides here: your own clip, or a free stock video."}
          </p>
        ) : (
          <>
            {/* this slide's video */}
            <section className="flex flex-col gap-2" aria-label={`Slide ${index + 1} background video`}>
              {backdrop ? (
                <>
                  {src && <video key={src} src={src} muted loop autoPlay playsInline aria-label={`Background video: ${backdrop.query}`} className="aspect-video w-full rounded-md border bg-muted object-cover" />}
                  <p className="truncate text-sm" title={backdrop.query}>
                    “{backdrop.query}”{" "}
                    <span className="text-xs text-muted-foreground">
                      · {backdrop.duration ? `${Math.round(backdrop.duration)}s, ` : ""}
                      loops
                    </span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {stock ? (
                      <>
                        Video by{" "}
                        <a href={backdrop.byUrl} target="_blank" rel="noreferrer" className={link}>
                          {backdrop.by}
                        </a>{" "}
                        on{" "}
                        <a href={backdrop.url} target="_blank" rel="noreferrer" className={link}>
                          {from?.name}
                        </a>
                      </>
                    ) : (
                      "Your video"
                    )}
                  </p>
                  <div className="flex flex-wrap gap-2 pt-1">
                    {stock && settings.hasKey && backdrop.source === settings.provider && (
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => void studio.findBackdrop(index, { shuffle: true })}>
                        <Shuffle /> Shuffle
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void studio.removeBackdrop(index)}>
                      <Trash2 /> Remove
                    </Button>
                  </div>
                </>
              ) : (
                <p className="text-xs leading-snug text-muted-foreground">
                  No video behind this slide yet. It plays full-screen behind the text, under a soft layer in your theme&apos;s colours.
                </p>
              )}
            </section>

            {/* your own clip */}
            <section className="flex flex-col gap-1.5" aria-label="Upload a video">
              <input
                ref={fileRef}
                type="file"
                accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov,.m4v"
                className="hidden"
                aria-hidden
                tabIndex={-1}
                onChange={(e) => {
                  void upload(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <Button size="sm" variant={backdrop ? "outline" : "default"} disabled={busy} onClick={() => fileRef.current?.click()}>
                {uploading ? <Loader2 className="animate-spin" /> : <Upload />}
                {uploading ? "Uploading…" : backdrop ? "Upload a different video" : "Upload a video"}
              </Button>
              <p className="text-[11px] leading-snug text-muted-foreground">
                MP4, WebM or MOV, up to 40 MB. Free clips to download:{" "}
                {FREE_CLIPS.map((c, i) => (
                  <span key={c.href}>
                    {i > 0 && " · "}
                    <a href={c.href} target="_blank" rel="noreferrer" className={link}>
                      {c.label}
                    </a>
                  </span>
                ))}
                .
              </p>
            </section>

            {settings.hasKey && (
              <form
                className="flex flex-col gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  search();
                }}
              >
                <label htmlFor="pm-footage" className="text-sm font-medium">
                  {backdrop ? "Or find a stock video" : "Or find a free stock video"} on {LIBRARY[settings.provider ?? "pixabay"].name}
                </label>
                <div className="flex gap-1.5">
                  <Input id="pm-footage" value={words} maxLength={80} onChange={(e) => setWords(e.target.value)} placeholder="ocean waves at sunset" className="h-8" />
                  <Button type="submit" size="sm" className="h-8" disabled={busy || !words.trim()}>
                    {studio.busy ? <Loader2 className="animate-spin" /> : <Search />} Search
                  </Button>
                </div>
                <p className="text-[11px] leading-snug text-muted-foreground">2 to 4 words for something a camera can film: “busy office”, “rain on a window”.</p>
              </form>
            )}
          </>
        )}

        {settings.hasKey && settings.provider ? (
          <>
            <section className="flex items-start justify-between gap-3 rounded-lg border bg-card/50 p-3" aria-label="Automatic background videos">
              <div>
                <p className="text-sm font-medium">For new slides</p>
                <p className="text-xs leading-snug text-muted-foreground">
                  {settings.auto ? "On: the AI picks a stock video when it plans the slides (not for charts)." : "Off: slides get a video only when you add one."}
                </p>
              </div>
              <Button size="sm" variant={settings.auto ? "outline" : "default"} onClick={() => void save({ auto: !settings.auto })}>
                {settings.auto ? "Turn off" : "Turn on"}
              </Button>
            </section>
            <footer className="flex flex-col gap-1 border-t pt-3 text-[11px] text-muted-foreground">
              <p>
                <a href={LIBRARY[settings.provider].site} target="_blank" rel="noreferrer" className={`font-medium ${link}`}>
                  Videos provided by {LIBRARY[settings.provider].name}
                </a>
                . Free to use; each video&apos;s creator is credited above.
              </p>
              <p className="flex flex-wrap items-center gap-1">
                <KeyRound className="size-3" />
                {settings.keySource === "env" ? (
                  `${LIBRARY[settings.provider].name} key from the server's settings.`
                ) : (
                  <>
                    {LIBRARY[settings.provider].name} key saved.
                    <button type="button" className={link} onClick={() => void save({ provider: settings.provider!, apiKey: "" })}>
                      Remove
                    </button>
                  </>
                )}
                {(["pixabay", "pexels"] as const)
                  .filter((p) => p !== settings.provider && settings.keys[p])
                  .map((p) => (
                    <button key={p} type="button" className={`ml-1 ${link}`} onClick={() => void save({ provider: p })}>
                      Use {LIBRARY[p].name} instead
                    </button>
                  ))}
              </p>
            </footer>
          </>
        ) : (
          <KeySetup onSave={(provider, key) => save({ provider, apiKey: key })} />
        )}
      </div>
    </div>
  );
}

/**
 * Stock videos chosen by the AI from its keywords need a free library key: Pixabay (any free account), or an existing
 * Pexels key (Pexels paused new keys). Checked with the library before it's saved.
 */
function KeySetup({ onSave }: { onSave: (provider: StockProvider, key: string) => Promise<boolean> }) {
  const [provider, setProvider] = useState<StockProvider>("pixabay");
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const lib = LIBRARY[provider];
  return (
    <form
      className="flex flex-col gap-2 rounded-lg border bg-card/50 p-3 text-xs"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!key.trim()) return;
        setSaving(true);
        if (await onSave(provider, key.trim())) setKey("");
        setSaving(false);
      }}
    >
      <p className="flex items-center gap-1.5 text-sm font-medium">
        <KeyRound className="size-3.5" /> Stock videos picked by the AI
      </p>
      <p className="leading-snug text-muted-foreground">
        Add a free {lib.name} key and the AI finds a video for each new slide from its keywords. You can also search by typing words.
      </p>
      {provider === "pixabay" ? (
        <ol className="list-decimal space-y-0.5 pl-4 leading-snug">
          <li>Log in (or sign up free) at pixabay.com.</li>
          <li>
            Open{" "}
            <a href={lib.keyPage} target="_blank" rel="noreferrer" className="underline underline-offset-2">
              {lib.keyHelp}
            </a>
            : your key is in the Parameters table, next to “key (required)”.
          </li>
          <li>Paste it here.</li>
        </ol>
      ) : (
        <p className="leading-snug text-muted-foreground">Pexels has paused new keys, so this only helps if you already have one.</p>
      )}
      <label className="grid gap-1.5">
        <span className="font-medium">{lib.name} API key</span>
        <Input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} className="h-8" />
      </label>
      <Button type="submit" size="sm" disabled={saving || !key.trim()}>
        {saving && <Loader2 className="animate-spin" />} {saving ? `Checking with ${lib.name}…` : "Save key"}
      </Button>
      <p className="text-[11px] leading-snug text-muted-foreground">
        Stored only in this app&apos;s local database, never shown again.{" "}
        <button type="button" className="underline underline-offset-2" onClick={() => setProvider(provider === "pixabay" ? "pexels" : "pixabay")}>
          {provider === "pixabay" ? "Have a Pexels key instead?" : "Use a Pixabay key instead"}
        </button>
      </p>
    </form>
  );
}
