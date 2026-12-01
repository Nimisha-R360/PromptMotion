import type { ComponentMeta } from "@backend/runtime/registry";
import { CATEGORY_SLOT } from "@backend/runtime/demo";

/**
 * The real source of each library component, loaded lazily as text (Vite `?raw`), so the Library page can show the
 * code next to the live preview. Nothing is bundled up front: each file is fetched the first time it is opened.
 *
 *  remotion / anime / motion / gsap → its entry in backend/runtime/engines/<engine>.ts (just that component's block)
 *  onda      → backend/runtime/onda/components/<slug>/*.tsx
 *  magicui   → backend/components/magicui/<slug>.tsx
 *  remocn    → backend/components/remocn/<slug>.tsx (templates: components/remocn/templates/<slug>/index.tsx)
 *  lottie    → the shared Lottie player (the animation itself is a JSON file)
 */
type Loader = () => Promise<string>;
const raw = (m: Record<string, unknown>) => m as Record<string, Loader>;

const ENGINES = raw(import.meta.glob("@backend/runtime/engines/{remotion,anime,motion,gsap}.ts", { query: "?raw", import: "default" }));
const ONDA = raw(import.meta.glob("@backend/runtime/onda/components/*/*.tsx", { query: "?raw", import: "default" }));
const MAGICUI = raw(import.meta.glob("@backend/components/magicui/*.tsx", { query: "?raw", import: "default" }));
const REMOCN = raw(import.meta.glob("@backend/components/remocn/*.tsx", { query: "?raw", import: "default" }));
const REMOCN_TEMPLATES = raw(import.meta.glob("@backend/components/remocn/templates/*/index.tsx", { query: "?raw", import: "default" }));
const LOTTIE = raw(import.meta.glob("@backend/components/lottie/lottie-animation.tsx", { query: "?raw", import: "default" }));

export interface ComponentSource {
  /** path shown above the code, relative to the repo */
  file: string;
  code: string;
  /** true when the code is the shared player/host, not this component alone */
  shared?: boolean;
}

const find = (files: Record<string, Loader>, test: (path: string) => boolean) => Object.entries(files).find(([p]) => test(p));
const repoPath = (p: string) => "backend/" + p.replace(/^.*?\/backend\//, "");

/**
 * Cut one `"id": (el, ctx) => { … }` entry out of an engine file: from the key to the matching closing brace,
 * skipping braces inside strings, template literals and comments.
 */
export function extractEntry(source: string, id: string): string | null {
  const start = source.indexOf(`"${id}"`);
  if (start < 0) return null;
  const lineStart = source.lastIndexOf("\n", start) + 1;
  let i = source.indexOf("{", source.indexOf("=>", start));
  if (i < 0) return null;
  let depth = 0;
  const templates: number[] = []; // brace depth at which each open `${` started
  for (; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "/" && next === "/") {
      i = source.indexOf("\n", i);
      if (i < 0) break;
      continue;
    }
    if (ch === "/" && next === "*") {
      i = source.indexOf("*/", i + 2) + 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      for (i++; i < source.length && source[i] !== ch; i++) if (source[i] === "\\") i++;
      continue;
    }
    if (ch === "`" || (ch === "}" && templates.length && templates[templates.length - 1] === depth)) {
      if (ch === "}") templates.pop();
      // inside a template literal until the closing backtick or a `${`
      for (i++; i < source.length; i++) {
        if (source[i] === "\\") i++;
        else if (source[i] === "`") break;
        else if (source[i] === "$" && source[i + 1] === "{") {
          templates.push(depth);
          i++;
          break;
        }
      }
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) {
      const end = source.indexOf("\n", i);
      const block = source.slice(lineStart, end < 0 ? undefined : end).replace(/,\s*$/, ",");
      // un-indent to the key's column
      const indent = block.match(/^ */)?.[0].length ?? 0;
      return block
        .split("\n")
        .map((l) => l.slice(Math.min(indent, l.match(/^ */)?.[0].length ?? 0)))
        .join("\n");
    }
  }
  return null;
}

const cache = new Map<string, Promise<ComponentSource | null>>();

export function loadSource(c: ComponentMeta): Promise<ComponentSource | null> {
  if (!cache.has(c.id)) cache.set(c.id, resolve(c).catch(() => null));
  return cache.get(c.id)!;
}

async function resolve(c: ComponentMeta): Promise<ComponentSource | null> {
  const slug = c.id.split(".").pop()!;
  switch (c.framework) {
    case "remotion":
    case "anime":
    case "motion":
    case "gsap": {
      const hit = find(ENGINES, (p) => p.endsWith(`/engines/${c.framework}.ts`));
      if (!hit) return null;
      const code = extractEntry(await hit[1](), c.id);
      return code ? { file: repoPath(hit[0]), code } : null;
    }
    case "onda": {
      const files = Object.entries(ONDA).filter(([p]) => p.includes(`/components/${slug}/`));
      // the component file (PascalCase), not helpers
      const hit = files.find(([p]) => /\/[A-Z][^/]*\.tsx$/.test(p)) ?? files[0];
      return hit ? { file: repoPath(hit[0]), code: await hit[1]() } : null;
    }
    case "magicui": {
      const hit = find(MAGICUI, (p) => p.endsWith(`/magicui/${slug}.tsx`));
      return hit ? { file: repoPath(hit[0]), code: await hit[1]() } : null;
    }
    case "remocn": {
      const name = c.id.slice("remocn.".length);
      const hit = find(REMOCN, (p) => p.endsWith(`/remocn/${name}.tsx`)) ?? find(REMOCN_TEMPLATES, (p) => p.endsWith(`/templates/${name}/index.tsx`));
      return hit ? { file: repoPath(hit[0]), code: await hit[1]() } : null;
    }
    case "lottie": {
      const hit = Object.entries(LOTTIE)[0];
      return hit ? { file: repoPath(hit[0]), code: await hit[1](), shared: true } : null;
    }
    default:
      return null;
  }
}

/** How a slide uses the component (the SlideSpec field the designer / Director writes). */
export function usageSnippet(c: ComponentMeta): string {
  if (c.category === "card") return `// slide spec\n{\n  "layout": "cards",\n  "card": "${c.id}"\n}`;
  const slot = CATEGORY_SLOT[c.category as keyof typeof CATEGORY_SLOT];
  const layout = c.category === "scene" ? `\n  "layout": "showcase",` : c.category === "chart" ? `\n  "layout": "chart",` : "";
  return `// slide spec\n{${layout}\n  "animations": {\n    "${slot}": "${c.id}"\n  }\n}`;
}
