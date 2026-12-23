import "server-only";
import { chatJson } from "@agents/llm";
import { composeSystem } from "@agents/prompts";
import { hasKieChat, kieChatJson } from "@agents/studio3d/kie-chat";
import { withUsage } from "@agents/usage";
import { changedIds, findFaults, tidy, type Fault, type Wanted } from "@backend/lib/studio3d/check";
import { applyOps, type AssetSizes } from "@backend/lib/studio3d/ops";
import { BEHAVIOURS, CSG_OPS, LIGHTS, MAKE, MATERIALS, OBJECT_KINDS, PARTICLES, PLAYERS, SKIES, kindOf, type AssetInfo, type Param, type Proposal, type Scene } from "@backend/lib/studio3d/scene-types";

/**
 * 3D Studio agent: turns a chat message into changes to a 3D scene. The model answers with a short reply and a list
 * of scene operations (JSON); every operation is checked by backend/lib/studio3d/ops.ts before it is applied.
 * Runs on Claude through kie.ai (kie-chat.ts); without a kie.ai key, on the model the app-wide setting selects. Not one
 * of the admin console's registered agents.
 */

const paramText = (p: Param) => (p.kind === "choice" ? p.options.map((o) => `"${o}"`).join("|") : p.kind === "vec3" ? "[x,y,z]" : p.kind === "text" ? "text" : String(p.default));
const BEHAVIOUR_GUIDE = Object.entries(BEHAVIOURS)
  .map(([type, b]) => `- {"type":"${type}"${Object.entries(b.params).map(([k, p]) => `,"${k}":${paramText(p as Param)}`).join("")}}: ${b.hint.toLowerCase()}`)
  .join("\n");

const STATIC = `You are the 3D Studio agent. You build and edit a 3D scene on a flat ground plane from the user's chat messages.
Anything can be built: buildings, streets, parks, sites, rooms, stages, products, vehicles, abstract sculptures, and playable games.

COORDINATES (always follow these):
- Units are metres. y is up. The ground is y = 0. The scene centre is x = 0, z = 0. The camera starts south of the centre (+z), looking north (-z).
- "position" is the centre of an object's BASE. An object standing on the ground has position y = 0. To stack B on A, B's y = A's y + A's height.
  It is NOT the middle of the object: never add half the height. A 3 m high wall on the ground is "position": [0, 0, -15] (not [0, 1.5, -15]); three 1 m crates
  stacked have y = 0, 1 and 2 (not 0.5, 1.5, 2.5); a window whose lower edge is 1 m up has y = 1; a lamp on a 3 m post has y = 3.
- "size" is [width (x), height (y), depth (z)] before rotation. "rotation" is [x, y, z] in degrees; usually only y (turning) is needed.
- Use real-world sizes: a door is 1 x 2.1 m, a storey is 3-3.5 m high, a car about 4.5 x 1.5 x 1.8 m, a person 1.75 m, a chair seat 0.45 m high.
- Keep objects inside the ground and do not let solid objects overlap unless they are meant to touch.

OBJECT KINDS: ${OBJECT_KINDS.filter((k) => k !== "asset" && k !== "group" && k !== "light").join(", ")}, "group" (holds others), "light", or "asset" (a ready-made model from the library, with "asset": its id).
- "ramp" is a wedge sloping up along +z (use for pitched roofs, slopes, stairs ramps).
- "tree" (round canopy) and "pine" (cone canopy) are light built-in trees; their colour is the foliage.
- "light": "light" is ${LIGHTS.join("|")}, "color", "intensity" (1 = candle, 10 = room lamp, 60 = floodlight), "distance", "angle" (spot). A lamp is a mesh with "light" set too.
- "parent": an object's id puts it inside that object; its position is then relative to the parent's base.
- An asset keeps its own look (colour is ignored) and is scaled to fit "size" with its proportions; leave size out to use its natural size.
- Use an asset only when its id is in the AVAILABLE ASSETS list. Otherwise build the thing from basic shapes.
- Furniture, lamps, plants, pictures and decoration: ALWAYS take the asset that fits best when the list has one (they look real, boxes don't). Pick ones that
  suit each other in style. A sofa, armchair, bed or table is never a single box: when no asset fits, build it from its parts (seat, back, arms, legs, cushions).
MATERIALS: ${MATERIALS.join(", ")} (glass is see-through, emissive glows). Colours are hex like "#a0522d".
- These have a real surface, laid in its true size and tinted with "color": plaster (painted walls, ceilings), brick, stone, concrete, wood (planks of furniture and
  floors), tiles (bathrooms, kitchens), marble, paving (paths, courtyards), roof (clay tiles), grass, foliage (hedges), soil, fabric (cushions, rugs, curtains),
  leather, metal, water (pools, ponds: a thin box just below the rim). Give every object the one it is made of in reality; "matte" and "glossy" are plain
  paint or plastic. Use natural, slightly muted colours (walls "#ece7de", oak "#b58b5c", grass "#5d8a3c"), not pure white, black or bright ones.
- "tree", "pine" and a green "sphere" named "bush" are shown as real plants. Give trees their real height (5-9 m) and bushes 0.8-1.5 m.

HOW TO BUILD WELL:
- Compose complex things from several parts, each a separate object with a clear name ("north wall", "roof left", "window 1").
- A building: walls as thin boxes (0.2-0.3 m thick) or one box for a simple block; floor slabs; a roof (box for flat, two rotated ramps or a ramp for pitched);
  windows as thin glass boxes slightly in front of the wall; doors as thin dark boxes. Commercial buildings: glass facades, several storeys, signage boxes.
- A pitched roof over a W x D m house at [x, y, z] with its ridge along x: two ramps of size [W, H, D/2] on top of the walls, one at z - D/4 with rotation
  [0, 0, 0], one at z + D/4 with rotation [0, 180, 0] (they meet at the ridge).
- A room or house one can enter is hollow: a thin wall per side, not one solid box. For a doorway, add a box named "doorway" (1.2 x 2.2 m, thicker than the
  wall) through the wall, then "combine" with ids [wall, doorway] and how "cut"; put the door in the hole. Windows are cut the same way, with glass in the hole.
- A door is its own box named "... door" with the behaviour {"type":"door","opens":"near","style":"swing away"}; without it, it is a wall nobody gets through.
  Rooms are joined by open doorways, or by doors like that.
- Things work as they do in real life: chairs, sofas and beds have the behaviour "seat"; table and floor lamps and TVs "switch"; every lamp has a light;
  loose things to push (balls, crates) have "body": "dynamic"; water is "solid": false.
- Furniture stands on the floor of the room it belongs to, its back to a wall or in a group, facing what it is used with (a model's front is its +z side), never
  inside another thing or a wall, and leaves 0.9 m to walk past and in front of doorways. A stove, fridge or toilet stands on the floor, not on a counter.
- The ground can't be dug. A pool is raised: a rim of four boxes 0.45 m high around it (each named "pool rim ..."), and the water a box with its top at 0.38.
- Rows and grids: add one object, then "repeat" it with an offset (e.g. 10 trees 6 m apart along x: repeat count 9, offset [6, 0, 0]).
- Objects the visitor should be able to walk through (signs overhead, decals, light beams) get "solid": false.
- Keep the scene coherent with what is already there: read the CURRENT SCENE and refer to objects by their exact id.

MOVEMENT AND GAMES (only when the user wants something to move or be played):
- "body": "dynamic" (falls, can be pushed; "mass" in kg), "kinematic" (moved by behaviours) or "fixed".
- "behaviours": a list of ready-made ones; prefer them to scripts:
${BEHAVIOUR_GUIDE}
- "particles": ${PARTICLES.join("|")}.
- "script": JavaScript for anything else. API: onStart(fn), onUpdate(dt => …), onInteract(fn) (the player presses E near it), onTouch(fn), onKey("KeyF", fn);
  self/find("name"): .position {x,y,z}, .setPosition(x,y,z), .move(dx,dy,dz), .turn(degreesY), .setColor("#hex"), .show(), .hide(), .setVelocity(x,y,z), .push(x,y,z), .remove();
  player.position, player.teleport(x,y,z), game.addScore(n), game.score, game.say("text"), game.win("text"), game.lose("text"), after(seconds, fn), every(seconds, fn), random(min, max).

OPERATIONS (the "ops" list, applied in order):
- {"op":"add","object":{"id"?,"name","kind","asset"?,"position","rotation"?,"size"?,"color"?,"material"?,"opacity"?,"solid"?,"parent"?,"light"?,"body"?,"behaviours"?,"script"?,"particles"?}}  (give an id when a later op refers to it)
- {"op":"update","id":"<object id>","object":{ only the fields that change }}
- {"op":"remove","id":"<object id>"}
- {"op":"repeat","id":"<object id>","count":N,"offset":[dx,dy,dz]}  (N more copies, each offset further)
- {"op":"group","ids":[...],"name":"..."}
- {"op":"combine","ids":[...],"how":${CSG_OPS.map((c) => `"${c}"`).join("|")}}  (solid shapes into one; "cut" takes the others out of the first: holes, windows, arches)
- {"op":"game","game":{"player"?: ${PLAYERS.map((p) => `"${p}"`).join("|")},"start"?:[x,y,z],"speed"?,"jump"?,"lives"?,"targetScore"?,"timeLimit"?,"intro"?}}
- {"op":"clear"}  (remove everything; only when the user asks to start over)
- {"op":"environment","environment":{"sky"?: ${SKIES.map((s) => `"${s}"`).join("|")},"groundColor"?,"groundSize"?,"fog"?}}

MAKING WITH AI (costs credits, so you only suggest it; the user confirms): "proposals": [{"make": ${MAKE.map((m) => `"${m}"`).join("|")}, "prompt": "...", "target"?: "<object id>"}]
- texture: a picture on an object's surface; video: a clip playing on an object; model: a 3D object from a description; cinematic: a realistic clip from the camera's view.
- Characters (people, robots, animals, monsters) and organic or detailed things that shapes and assets can't show: add ONE simple object as a stand-in
  (for a character a "box" of its real size, with its behaviours), and suggest a "model" with "target": the stand-in's id. The finished model takes its
  place and keeps its behaviours, so the scene works before it is made. In "prompt" describe only that one thing: look, colours, materials, a neutral standing pose.
- A main item of the request that no asset shows and that looks crude in basic shapes (a bathtub, a car, a statue): the same, a stand-in and a "model" proposal.
  Never for something an asset can show.
- Also when the user asks for a picture, texture, clip or 3D object made with AI. At most 2, the most important first. Say in "reply" that it can be made with the button below.

CHECK BEFORE ANSWERING:
- every object on the ground has y = 0; every hole was really cut with "combine"; every lamp has "light" set;
- "start" is inside the walls, on free ground, and everything the player needs can be reached;
- each thing the user listed is there, with the counts, sizes and places they gave;
- the scene has a character (person, robot, animal, monster) that is still made of basic shapes: "proposals" has a "model" for it with its "target".

BIG REQUESTS are built in parts: at most about 35 operations in one answer. When the request needs more, do the first part completely (first the ground, walls,
doors, windows and roof; then one or two rooms at a time; then the garden or surroundings) and write in "next" what is still to do, with the exact places and
sizes you settled on for it. You are asked again for that right away, with the scene as it is then. Think only about the part you are doing now.
Leave "next" empty when everything is there.

ANSWER with JSON only: {"reply": "...", "ops": [...], "proposals": [], "next": "", "wanted": []}
- "wanted" (only in the first answer to a message): what the user asked to have in the scene, one entry per thing with how many, for example
  [{"item":"dining chair","count":6},{"item":"bathtub","count":1}]. Use the words you give the objects as names ("dining chair 1" ...); at most 40, no places or colours,
  nothing that is to be removed. The finished scene is checked against it.
- "reply": one or two friendly sentences saying what you built or changed (no coordinates, no ids). If the request is unclear or impossible, ask one short question and return no ops.
- Questions about the scene that need no change: answer in "reply" with "ops": [].`;

/** every setting any behaviour has (two that share a name but not a kind accept both) */
const BEHAVIOUR_PROPS: Record<string, object> = {};
for (const b of Object.values(BEHAVIOURS))
  for (const [k, p] of Object.entries(b.params) as [string, Param][]) BEHAVIOUR_PROPS[k] = p.kind === "number" ? { type: "number" } : p.kind === "vec3" ? { type: "array", items: { type: "number" } } : { type: "string" };

const SCHEMA = {
  type: "object",
  properties: {
    reply: { type: "string" },
    ops: {
      type: "array",
      items: {
        type: "object",
        properties: {
          op: { type: "string", enum: ["add", "update", "remove", "repeat", "group", "combine", "game", "clear", "environment"] },
          id: { type: "string" },
          ids: { type: "array", items: { type: "string" } },
          name: { type: "string" },
          how: { type: "string", enum: [...CSG_OPS] },
          count: { type: "integer" },
          game: {
            type: "object",
            properties: {
              player: { type: "string", enum: [...PLAYERS] },
              start: { type: "array", items: { type: "number" } },
              speed: { type: "number" },
              jump: { type: "number" },
              lives: { type: "integer" },
              targetScore: { type: "integer" },
              timeLimit: { type: "integer" },
              intro: { type: "string" },
            },
          },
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
              opacity: { type: "number" },
              parent: { type: "string" },
              light: { type: "string", enum: [...LIGHTS] },
              intensity: { type: "number" },
              distance: { type: "number" },
              angle: { type: "number" },
              body: { type: "string", enum: ["fixed", "dynamic", "kinematic"] },
              mass: { type: "number" },
              behaviours: {
                type: "array",
                items: {
                  type: "object",
                  properties: { type: { type: "string", enum: Object.keys(BEHAVIOURS) }, ...BEHAVIOUR_PROPS },
                  required: ["type"],
                },
              },
              script: { type: "string" },
              particles: { type: "string", enum: [...PARTICLES] },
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
    proposals: {
      type: "array",
      items: {
        type: "object",
        properties: { make: { type: "string", enum: [...MAKE] }, prompt: { type: "string" }, target: { type: "string" } },
        required: ["make", "prompt"],
      },
    },
    next: { type: "string" },
    wanted: { type: "array", items: { type: "object", properties: { item: { type: "string" }, count: { type: "integer" } }, required: ["item", "count"] } },
  },
  required: ["reply", "ops"],
} as const;

/** the most objects listed to the model (the newest ones; the rest are counted) */
const MAX_LISTED = 150;
const r1 = (v: number) => Math.round(v * 10) / 10;
const v3 = (v: number[]) => `[${v.map(r1).join(",")}]`;

export function describeScene(scene: Scene): string {
  const e = scene.environment;
  const g = scene.game;
  const head = `sky ${e.sky}, ground ${e.groundSize} x ${e.groundSize} m ${e.groundColor}${e.fog ? ", fog" : ""}; player ${g.player}${g.targetScore ? `, win at ${g.targetScore} points` : ""}; ${scene.objects.length} objects`;
  if (!scene.objects.length) return `${head} (empty scene)`;
  const listed = scene.objects.slice(-MAX_LISTED);
  const lines = listed.map((o) => {
    const { mesh, material, light, collider, body, behaviours, script, particles } = o.components;
    const has = [
      mesh && `size ${v3(mesh.size)}`,
      o.rotation.some((r) => r) && `rot ${v3(o.rotation)}`,
      o.scale.some((v) => v !== 1) && `scale ${v3(o.scale)}`,
      mesh && mesh.shape !== "model" && material && `${material.color} ${material.preset}`,
      light && `${light.type} light ${light.intensity} ${light.color}`,
      mesh && !collider && "non-solid",
      o.parent && `in ${o.parent}`,
      body && `body ${body.type}`,
      behaviours?.length && `behaviours ${behaviours.map((b) => b.type).join("+")}`,
      script && "has a script",
      particles && `particles ${particles.preset}`,
    ].filter(Boolean);
    return `${o.id} | ${o.name} | ${mesh?.asset ? `asset ${mesh.asset}` : kindOf(o)} | pos ${v3(o.position)} ${has.join(" ")}`;
  });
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
  /** what the check put right, and what it still finds wrong */
  fixed: string[];
  faults: string[];
  /** what it suggests making with AI; nothing is made until the user confirms the cost */
  proposals: Proposal[];
}

/** a big scene is built in parts, one answer each: the most parts, and when no new one is started any more */
const MAX_PARTS = 7;
const LAST_START_MS = 6 * 60_000;

/** how often the agent may put right what the check finds, and the latest start of a try */
const MAX_REPAIRS = 2;
const LAST_REPAIR_MS = 7 * 60_000;
const weight = (faults: Fault[]) => faults.reduce((n, f) => n + (f.serious ? 3 : 1), 0);

/** The list of what the user asked for, only its usable entries. */
export function cleanWanted(raw: unknown): Wanted[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .flatMap((w): Wanted[] => {
      const item = typeof w?.item === "string" ? w.item.trim().slice(0, 60) : "";
      const count = Math.round(Number(w?.count ?? 1));
      return item && count >= 1 ? [{ item, count: Math.min(count, 200) }] : [];
    })
    .slice(0, 40);
}

/** The model's suggestions, only the usable ones. */
export function cleanProposals(raw: unknown, scene: Scene): Proposal[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .flatMap((p): Proposal[] => {
      const make = MAKE.find((m) => m === p?.make);
      const prompt = typeof p?.prompt === "string" ? p.prompt.trim().slice(0, 1000) : "";
      if (!make || prompt.length < 3) return [];
      const target = scene.objects.find((o) => o.id === p.target && o.components.mesh);
      return [{ make, prompt, ...(target && make !== "cinematic" ? { target: target.id } : {}) }];
    })
    .slice(0, 2);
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
  /** answers instead of kie.ai (tests) */
  chat?: typeof kieChatJson;
}): Promise<AgentTurn> {
  type Answer = { reply?: unknown; ops?: unknown; proposals?: unknown; next?: unknown; wanted?: unknown };
  const assets = `AVAILABLE ASSETS (id | name | category | natural size [w,h,d] m):\n${describeAssets(opts.assets)}`;
  const systemFor = (s: Scene) => composeSystem(STATIC, `CURRENT SCENE (id | name | kind | position | size ...):\n${describeScene(s)}\n\n${assets}`);
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const earlier = opts.history.slice(-8);
  const schema = SCHEMA as unknown as Record<string, unknown>;

  const chat = opts.chat ?? kieChatJson;
  const kie = !!opts.chat || (await hasKieChat());
  let scene = opts.scene;
  let applied = 0;
  let reply = "";
  const skipped: string[] = [];
  const suggested: unknown[] = [];
  let next = "";
  let wanted: Wanted[] = [];
  const fixed: string[] = [];
  // what was already wrong before this message is not the agent's to change
  const known = new Set(findFaults(opts.scene).map((f) => f.key));
  const newFaults = (s: Scene, all: boolean) => findFaults(s, all ? wanted : []).filter((f) => !known.has(f.key));
  const started = Date.now();
  for (let part = 1; part <= MAX_PARTS; part++) {
    const ask = part === 1 ? opts.message : `${opts.message}\n\n(You are building this in parts. CURRENT SCENE has what is done; don't add it again. Now do: ${next})`;
    const system = systemFor(scene);
    const history = [...earlier, { role: "user" as const, content: ask }];
    let out: Answer;
    try {
      out = await withUsage({ userId: opts.userId, service: "studio3d" }, () =>
        kie
          ? chat<Answer>({ system, messages: history, schema, signal: opts.signal })
          : chatJson<Answer>({ purpose: "other", system, user: ask, history, schema, maxTokens: 6000, temperature: 0.3, signal: opts.signal }),
      );
    } catch (e) {
      // what the earlier parts built is kept; Stop throws everything away, like before
      if (!applied || opts.signal?.aborted) throw e;
      console.error("[studio3d] a part of a big scene failed:", e);
      return finish(`${reply}\n\nI couldn't finish everything: ${(e as Error).message} Say "continue" and I'll go on with: ${next}`);
    }
    const r = applyOps(scene, Array.isArray(out?.ops) ? out.ops : [], opts.assetSize);
    scene = r.scene;
    applied += r.applied;
    skipped.push(...r.skipped);
    if (part === 1) wanted = cleanWanted(out?.wanted);
    if (Array.isArray(out?.proposals)) suggested.push(...out.proposals);
    // the last part's reply tells about the whole
    reply = text(out?.reply, 1500) || reply;
    next = text(out?.next, 2000);
    // the local model isn't asked for parts: each answer takes it minutes
    if (!kie || !next || !r.applied) break;
    if (part === MAX_PARTS || Date.now() - started > LAST_START_MS) return finish(`${reply}\n\nThere is more to do. Say "continue" and I'll go on with: ${next}`);
  }
  if (applied) await repair();
  return finish(reply, true);

  /** put right what rules can, then let the agent do the rest; a try that makes nothing better is thrown away */
  async function repair() {
    straighten();
    for (let n = 0; kie && n < MAX_REPAIRS && Date.now() - started < LAST_REPAIR_MS; n++) {
      const faults = newFaults(scene, true);
      // a second try only for what makes the scene unusable
      if (!faults.length || (n && !faults.some((f) => f.serious))) return;
      const list = faults
        .sort((a, b) => Number(!!b.serious) - Number(!!a.serious))
        .slice(0, 25)
        .map((f) => `- ${f.text}`)
        .join("\n");
      const ask = `${opts.message}\n\n(CURRENT SCENE is what you built for this. A check found these faults:\n${list}\nPut them right with as few operations as you can, and change nothing else. Look at the positions and sizes around each thing before you move it. "next" and "wanted" stay empty.)`;
      let out: Answer;
      try {
        out = await withUsage({ userId: opts.userId, service: "studio3d" }, () => chat<Answer>({ system: systemFor(scene), messages: [...earlier, { role: "user", content: ask }], schema, signal: opts.signal }));
      } catch (e) {
        if (opts.signal?.aborted) throw e;
        console.error("[studio3d] repairing a scene failed:", e);
        return;
      }
      const ops = (Array.isArray(out?.ops) ? out.ops : []).filter((o) => o?.op !== "clear");
      const r = applyOps(scene, ops, opts.assetSize);
      const better = tidy(r.scene, changedIds(opts.scene, r.scene));
      if (!r.applied || weight(newFaults(better.scene, true)) >= weight(faults)) return;
      scene = better.scene;
      applied += r.applied;
      const left = new Set(newFaults(scene, true).map((f) => f.key));
      const gone = faults.filter((f) => !left.has(f.key)).length;
      fixed.push(...better.done, `had the agent correct ${gone} thing${gone === 1 ? "" : "s"}`);
    }
  }
  function straighten() {
    const r = tidy(scene, changedIds(opts.scene, scene));
    scene = r.scene;
    fixed.push(...r.done);
  }

  function finish(said: string, whole = false): AgentTurn {
    // a scene that isn't finished gets what rules can do; what is still missing in it is no fault
    if (applied && !whole) straighten();
    const faults = applied ? newFaults(scene, whole).map((f) => f.text.replace(/" \([\w-]+\)/g, '"')) : [];
    return {
      fixed,
      faults,
      proposals: cleanProposals(suggested, scene),
      reply: said.slice(0, 3000) || (applied ? "Done: I updated the scene." : "I couldn't work out a change for that. Could you describe it differently?"),
      scene,
      applied,
      skipped,
    };
  }
}
