import type { Theme } from "@backend/runtime/themes";
import type { SlideSpec } from "@backend/runtime/types";
import { mediaUrl } from "@/lib/api";

const FALLBACK = {
  bg: "#1b1b23",
  bg2: "#15151c",
  surface: "rgba(255,255,255,0.08)",
  text: "#f4f4f6",
  muted: "#a1a1aa",
  accent: "#9b7dff",
  accent2: "#5cc8c0",
  display: "ui-sans-serif, system-ui, sans-serif",
  body: "ui-sans-serif, system-ui, sans-serif",
};

/** the miniature is laid out on a 384×216 stage and scaled to fit the filmstrip card (w-32 → 1/3) */
const STAGE_W = 384;
const STAGE_H = 216;
const SCALE = 1 / 3;

/**
 * A small still of a slide for the filmstrip: its own words (title, text, bullets, cards, numbers, picture) laid out
 * the way its layout places them, in the video's theme. Cheap to draw (no player per slide).
 */
/** `poster`: an AI shot's still (`asset:<id>`), shown whole in place of the design (null: an AI shot without one) */
export function SlideThumb({ spec, theme, projectId, poster }: { spec: SlideSpec; theme?: Theme; projectId: string; poster?: string | null }) {
  if (poster !== undefined) return <ShotThumb spec={spec} projectId={projectId} poster={poster} />;
  const t = theme ?? FALLBACK;
  const layout = spec.layout as string;
  const sub = spec.subtitle || spec.body;
  const image = spec.image ? (spec.image.startsWith("asset:") ? mediaUrl(projectId, spec.image) : spec.image) : null;
  const isVideo = !!image && /\.(mp4|webm|mov)(\?|$)/i.test(image);

  const clamp = (lines: number): React.CSSProperties => ({ display: "-webkit-box", WebkitLineClamp: lines, WebkitBoxOrient: "vertical", overflow: "hidden" });
  const title = (size = 26, center = false) => (
    <span className="block leading-tight font-bold" style={{ fontFamily: t.display, fontSize: size, color: t.text, textAlign: center ? "center" : "left", ...clamp(2) }}>
      {spec.title}
    </span>
  );
  const text = (value: string | undefined, size = 13, lines = 2, center = false) =>
    value ? (
      <span className="block leading-snug" style={{ fontFamily: t.body, fontSize: size, color: t.muted, textAlign: center ? "center" : "left", ...clamp(lines) }}>
        {value}
      </span>
    ) : null;
  const tile = (key: number, heading: string, body?: string, big = false) => (
    <span key={key} className="flex min-w-0 flex-1 flex-col gap-1 rounded-md p-2" style={{ background: t.surface, border: `1px solid ${t.accent}33` }}>
      <span className="block leading-tight font-bold" style={{ fontFamily: t.display, fontSize: big ? 22 : 12, color: big ? t.accent : t.text, ...clamp(1) }}>
        {heading}
      </span>
      {body && (
        <span className="block leading-snug" style={{ fontFamily: t.body, fontSize: 10, color: t.muted, ...clamp(2) }}>
          {body}
        </span>
      )}
    </span>
  );
  const picture = (className: string) =>
    image ? (
      isVideo ? (
        <video src={image} muted playsInline preload="metadata" className={className} />
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={image} alt="" loading="lazy" decoding="async" className={className} />
      )
    ) : (
      <span className={className} style={{ background: `linear-gradient(135deg, ${t.accent}, ${t.accent2})`, opacity: 0.7 }} />
    );

  let body: React.ReactNode;
  switch (layout) {
    case "hero":
    case "closing":
      body = (
        <span className="flex flex-col items-center gap-2.5">
          {title(32, true)}
          {text(sub, 14, 2, true)}
        </span>
      );
      break;
    case "big-number": {
      const stat = spec.stats?.[0];
      body = (
        <span className="flex flex-col items-center gap-2">
          <span className="block leading-none font-bold" style={{ fontFamily: t.display, fontSize: 56, color: t.accent }}>
            {stat?.value ?? spec.title}
          </span>
          {text(stat ? stat.label || spec.title : sub, 14, 2, true)}
        </span>
      );
      break;
    }
    case "quote":
      body = (
        <span className="flex flex-col items-center gap-2">
          <span className="block leading-none font-bold" style={{ fontSize: 40, color: t.accent }}>
            &ldquo;
          </span>
          <span className="block leading-snug font-semibold italic" style={{ fontFamily: t.display, fontSize: 18, color: t.text, textAlign: "center", ...clamp(3) }}>
            {spec.body || spec.title}
          </span>
          {text(spec.body ? spec.subtitle || spec.title : spec.subtitle, 11, 1, true)}
        </span>
      );
      break;
    case "stats":
    case "chart":
      body = (
        <span className="flex flex-col gap-3">
          {title(22)}
          <span className="flex gap-2">{(spec.stats ?? []).slice(0, 4).map((s, i) => tile(i, s.value, s.label, true))}</span>
        </span>
      );
      break;
    case "cards":
    case "timeline":
      body = (
        <span className="flex flex-col gap-3">
          {title(22)}
          <span className="flex gap-2">
            {(spec.items?.length ? spec.items : (spec.bullets ?? []).map((b) => ({ heading: b, text: "" })))
              .slice(0, 4)
              .map((it, i) => tile(i, it.heading, it.text))}
          </span>
        </span>
      );
      break;
    case "split-image":
      body = (
        <span className="flex items-center gap-4">
          <span className="flex min-w-0 flex-1 flex-col gap-2">
            {title(22)}
            {text(sub, 12, 3)}
          </span>
          {picture("block h-[150px] w-[45%] shrink-0 rounded-md object-cover")}
        </span>
      );
      break;
    case "showcase":
      body = (
        <span className="flex flex-col items-center gap-2">
          {title(20, true)}
          {picture("block h-[120px] w-[72%] rounded-md object-cover")}
        </span>
      );
      break;
    default:
      // title-bullets and anything new
      body = (
        <span className="flex flex-col gap-2">
          {title(24)}
          {text(sub, 12, 1)}
          {!!spec.bullets?.length && (
            <span className="flex flex-col gap-1">
              {spec.bullets.slice(0, 4).map((b, i) => (
                <span key={i} className="flex items-center gap-2" style={{ fontFamily: t.body, fontSize: 12, color: t.text }}>
                  <span className="block size-1.5 shrink-0 rounded-full" style={{ background: t.accent }} />
                  <span className="truncate">{b}</span>
                </span>
              ))}
            </span>
          )}
        </span>
      );
  }
  return (
    <span aria-hidden className="relative block size-full overflow-hidden" style={{ background: `linear-gradient(135deg, ${t.bg}, ${t.bg2})` }}>
      <span className="absolute top-0 left-0 flex flex-col justify-center px-7 py-5" style={{ width: STAGE_W, height: STAGE_H, transform: `scale(${SCALE})`, transformOrigin: "top left" }}>
        {body}
      </span>
    </span>
  );
}

/** an AI shot: its still, else the clip's first frame */
function ShotThumb({ spec, projectId, poster }: { spec: SlideSpec; projectId: string; poster: string | null }) {
  const clip = spec.fullFrame && spec.image?.startsWith("asset:") ? mediaUrl(projectId, spec.image) : null;
  const still = poster?.startsWith("asset:") ? mediaUrl(projectId, poster) : spec.backdrop?.src?.startsWith("asset:") ? mediaUrl(projectId, spec.backdrop.src) : null;
  const className = "absolute inset-0 size-full object-cover";
  return (
    <span className="absolute inset-0 block bg-black">
      {still ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={still} alt="" loading="lazy" decoding="async" className={className} />
      ) : clip ? (
        <video src={`${clip}#t=0.1`} muted playsInline preload="metadata" className={className} />
      ) : null}
    </span>
  );
}
