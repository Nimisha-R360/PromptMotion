import "server-only";
import { chatJson } from "@agents/llm";
import { composeSystem } from "@agents/prompts";
import { withUsage } from "@agents/usage";
import { applyOps, type AssetSizes } from "@backend/lib/studio3d/ops";
import { MATERIALS, OBJECT_KINDS, SKIES, type AssetInfo, type Scene } from "@backend/lib/studio3d/scene-types";

/**
 * 3D Studio agent: turns a chat message into changes to a 3D scene. The model answers with a short reply and a list
 * of scene operations (JSON); every operation is checked by backend/lib/studio3d/ops.ts before it is applied.
 * Runs on whatever model the app-wide setting selects (agents/llm.ts `chatJson`); not one of the admin console's
 * registered agents.
 */

const STATIC = `You are the 3D Studio agent. You build and edit a 3D scene on a flat ground plane from the user's chat messages.
Anything can be built: buildings, streets, parks, sites, rooms, stages, products, vehicles, abstract sculptures.

COORDINATES (always follow these):
- Units are metres. y is up. The ground is y = 0. The scene centre is x = 0, z = 0. The camera starts south of the centre (+z), looking north (-z).
- "position" is the centre of an object's BASE. An object standing on the ground has position y = 0. To stack B on A, B's y = A's y + A's height.
- "size" is [width (x), height (y), depth (z)] before rotation. "rotation" is [x, y, z] in degrees; usually only y (turning) is needed.
- Use real-world sizes: a door is 1 x 2.1 m, a storey is 3-3.5 m high, a car about 4.5 x 1.5 x 1.8 m, a person 1.75 m, a chair seat 0.45 m high.
- Keep objects inside the ground and do not let solid objects overlap unless they are meant to touch.

OBJECT KINDS: ${OBJECT_KINDS.filter((k) => k !== "asset").join(", ")}, or "asset" (a ready-made model from the library, with "asset": its id).
- "ramp" is a wedge sloping up along +z (use for pitched roofs, slopes, stairs ramps).
- "tree" (round canopy) and "pine" (cone canopy) are light built-in trees; their colour is the foliage.
- An asset keeps its own look (colour is ignored) and is scaled to fit "size" with its proportions; leave size out to use its natural size.
- Use an asset only when its id is in the AVAILABLE ASSETS list. Otherwise build the thing from basic shapes.
MATERIALS: ${MATERIALS.join(", ")} (glass is see-through, emissive glows). Colours are hex like "#a0522d".

HOW TO BUILD WELL:
- Compose complex things from several parts, each a separate object with a clear name ("north wall", "roof left", "window 1").
- A building: walls as thin boxes (0.2-0.3 m thick) or one box for a simple block; floor slabs; a roof (box for flat, two rotated ramps or a ramp for pitched);
  windows as thin glass boxes slightly in front of the wall; doors as thin dark boxes. Commercial buildings: glass facades, several storeys, signage boxes.
- Rows and grids: add one object, then "repeat" it with an offset (e.g. 10 trees 6 m apart along x: repeat count 9, offset [6, 0, 0]).
- Objects the visitor should be able to walk through (signs overhead, decals, light beams) get "solid": false.
- Keep the scene coherent with what is already there: read the CURRENT SCENE and refer to objects by their exact id.

OPERATIONS (the "ops" list, applied in order):
- {"op":"add","object":{"id"?,"name","kind","asset"?,"position","rotation"?,"size"?,"color"?,"material"?,"solid"?}}  (give an id when a later op refers to it)
- {"op":"update","id":"<object id>","object":{ only the fields that change }}
- {"op":"remove","id":"<object id>"}
- {"op":"repeat","id":"<object id>","count":N,"offset":[dx,dy,dz]}  (N more copies, each offset further)
- {"op":"clear"}  (remove everything; only when the user asks to start over)
- {"op":"environment","environment":{"sky"?: ${SKIES.map((s) => `"${s}"`).join("|")},"groundColor"?,"groundSize"?,"fog"?}}

ANSWER with JSON only: {"reply": "...", "ops": [...]}
- "reply": one or two friendly sentences saying what you built or changed (no coordinates, no ids). If the request is unclear or impossible, ask one short question and return no ops.
- Questions about the scene that need no change: answer in "reply" with "ops": [].`;

const SCHEMA = {
  type: "object",
  properties: {
    reply: { type: "string" },
    ops: {
      type: "array",
      items: {
        type: "object",
        properties: {
          op: { type: "string", enum: ["add", "update", "remove", "repeat", "clear", "environment"] },
          id: { type: "string" },
          count: { type: "integer" },
          offset: { type: "array", items: { type: "number" } },
          object: {
            type: "object",
            properties: {
              id: { type: "string" },
              name: { type: "string" },
              kind: { type: "string", enum: [...OBJECT_KINDS] },
              asset: { type: "string" },
              position: { type: "array", items: { type: "number" } },
              rotation: { type: "array", items: { type: "number" } },
              size: { type: "array", items: { type: "number" } },
              color: { type: "string" },
              material: { type: "string", enum: [...MATERIALS] },
              solid: { type: "boolean" },
            },
          },
          environment: {
            type: "object",
            properties: {
              sky: { type: "string", enum: [...SKIES] },
              groundColor: { type: "string" },
              groundSize: { type: "number" },
              fog: { type: "boolean" },
            },
          },
        },
        required: ["op"],
      },
    },
  },
  required: ["reply", "ops"],
} as const;

/** the most objects listed to the model (the newest ones; the rest are counted) */
const MAX_LISTED = 150;
const r1 = (v: number) => Math.round(v * 10) / 10;
const v3 = (v: number[]) => `[${v.map(r1).join(",")}]`;

export function describeScene(scene: Scene): string {
  const e = scene.environment;
  const head = `sky ${e.sky}, ground ${e.groundSize} x ${e.groundSize} m ${e.groundColor}${e.fog ? ", fog" : ""}; ${scene.objects.length} objects`;
  if (!scene.objects.length) return `${head} (empty scene)`;
  const listed = scene.objects.slice(-MAX_LISTED);
  const lines = listed.map(
    (o) =>
      `${o.id} | ${o.name} | ${o.kind === "asset" ? `asset ${o.asset}` : o.kind} | pos ${v3(o.position)} size ${v3(o.size)}${o.rotation.some((r) => r) ? ` rot ${v3(o.rotation)}` : ""}${o.kind === "asset" ? "" : ` ${o.color} ${o.material}`}${o.solid ? "" : " non-solid"}`,
  );
  const more = scene.objects.length - listed.length;
  return [head, ...(more > 0 ? [`(${more} older objects not listed)`] : []), ...lines].join("\n");
}

export function describeAssets(assets: AssetInfo[]): string {
  if (!assets.length) return "(none match this request: build from basic shapes)";
  return assets.map((a) => `${a.id} | ${a.name} | ${a.category} | natural size ${v3(a.size)}`).join("\n");
}

export interface AgentTurn {
  reply: string;
  scene: Scene;
  applied: number;
  skipped: string[];
}

/**
 * One chat turn: the model proposes operations for `message`, which are applied to `scene`.
 * `history` is the design's earlier chat (oldest first); `assets` the library assets worth showing the model.
 */
export async function runStudio3dTurn(opts: {
  userId: string;
  scene: Scene;
  message: string;
  history: { role: "user" | "assistant"; content: string }[];
  assets: AssetInfo[];
  assetSize: AssetSizes;
  signal?: AbortSignal;
}): Promise<AgentTurn> {
  const dynamic = `CURRENT SCENE (id | name | kind | position | size ...):\n${describeScene(opts.scene)}\n\nAVAILABLE ASSETS (id | name | category | natural size [w,h,d] m):\n${describeAssets(opts.assets)}`;
  const history = [...opts.history.slice(-8), { role: "user" as const, content: opts.message }];
  const out = await withUsage({ userId: opts.userId, service: "studio3d" }, () =>
    chatJson<{ reply?: unknown; ops?: unknown }>({
      purpose: "other",
      system: composeSystem(STATIC, dynamic),
      user: opts.message,
      history,
      schema: SCHEMA as unknown as Record<string, unknown>,
      maxTokens: 6000,
      temperature: 0.3,
      signal: opts.signal,
    }),
  );
  const reply = typeof out?.reply === "string" && out.reply.trim() ? out.reply.trim().slice(0, 1500) : "";
  const ops = Array.isArray(out?.ops) ? out.ops : [];
  const { scene, applied, skipped } = applyOps(opts.scene, ops, opts.assetSize);
  return {
    reply: reply || (applied ? "Done: I updated the scene." : "I couldn't work out a change for that. Could you describe it differently?"),
    scene,
    applied,
    skipped,
  };
}
