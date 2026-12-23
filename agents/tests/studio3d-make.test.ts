// 3D Studio · what is made with Kie.ai and what a file must be: options, prompts, Seed3D's answer, .glb preparation.
// Nothing here calls Kie.ai or the database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Document, NodeIO } from "@backend/node_modules/@gltf-transform/core";
import JSZip from "@backend/node_modules/jszip";
import { prepareGlb } from "@backend/lib/studio3d/glb";
import { DEFAULT_MAKE, estimateMake } from "@backend/lib/studio3d/kie-options";
import { cleanOptions, glbIn, makePrompt } from "@backend/lib/studio3d/make";
import { EMPTY_SCENE, type Scene } from "@backend/lib/studio3d/scene-types";
import { cleanProposals } from "@agents/studio3d/agent";
import { readAnswer, readStream } from "@agents/studio3d/kie-chat";
import { applyOps } from "@backend/lib/studio3d/ops";

async function triangle(scale = 1): Promise<Buffer> {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const position = doc.createAccessor().setType("VEC3").setBuffer(buffer).setArray(new Float32Array([0, 0, 0, 2, 0, 0, 0, 1, 0].map((v) => v * scale)));
  const prim = doc.createPrimitive().setAttribute("POSITION", position);
  doc.createScene().addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim)));
  return Buffer.from(await new NodeIO().writeBinary(doc));
}

test("estimates: a model costs its picture and Seed3D; a texture only the picture", () => {
  assert.equal(estimateMake("texture", DEFAULT_MAKE), 4);
  assert.equal(estimateMake("model", DEFAULT_MAKE), 86.08);
  assert.equal(estimateMake("video", DEFAULT_MAKE), 30);
  assert.equal(estimateMake("texture", { ...DEFAULT_MAKE, imageModel: "kling-4.0" }), null);
});

test("options: unknown models and lengths fall back to ones that exist", () => {
  const o = cleanOptions({ imageModel: "evil", videoModel: "veo-3.1", seconds: 99, detail: "ultra" }, "video");
  assert.equal(o.imageModel, DEFAULT_MAKE.imageModel);
  assert.equal(o.seconds, 8);
  assert.equal(o.detail, "low");
  assert.equal(cleanOptions(null, "texture").seamless, true);
  assert.equal(cleanOptions({ seamless: false }, "texture").seamless, false);
  assert.match(makePrompt("texture", "old brick", cleanOptions({}, "texture")), /tileable/);
  assert.doesNotMatch(makePrompt("texture", "a film poster", cleanOptions({ seamless: false }, "texture")), /tileable/);
});

test("Seed3D's answer: a .glb, or a ZIP with one; anything else is refused", async () => {
  const glb = await triangle();
  assert.equal(await glbIn(glb), glb);
  const zip = new JSZip();
  zip.file("out/model.glb", glb);
  assert.deepEqual(await glbIn(await zip.generateAsync({ type: "nodebuffer" })), glb);
  await assert.rejects(glbIn(await new JSZip().file("a.txt", "x").generateAsync({ type: "nodebuffer" })), /no \.glb/);
  await assert.rejects(glbIn(Buffer.from("<html>")), /didn't return/);
});

test("a .glb is checked, measured and compressed; a broken one is refused", async () => {
  const { data, size } = await prepareGlb(await triangle());
  assert.equal(data.toString("latin1", 0, 4), "glTF");
  assert.deepEqual(size.slice(0, 2), [2, 1]);
  // made in millimetres: brought to a sensible size
  assert.deepEqual((await prepareGlb(await triangle(1000))).size.slice(0, 2), [1, 0.5]);
  await assert.rejects(prepareGlb(Buffer.concat([Buffer.from("glTF"), Buffer.alloc(40)])), /can't be opened/);
  await assert.rejects(prepareGlb(Buffer.from("hello there, not a model")), /isn't a \.glb/);
});

test("the agent's suggestions: only known kinds, a target that exists, two at most", () => {
  const scene: Scene = structuredClone(EMPTY_SCENE);
  assert.deepEqual(cleanProposals("x", scene), []);
  assert.deepEqual(cleanProposals([{ make: "weapon", prompt: "abc" }, { make: "model", prompt: "a stone lion", target: "x" }, null], scene), [{ make: "model", prompt: "a stone lion" }]);
  assert.equal(cleanProposals(Array(5).fill({ make: "texture", prompt: "brick" }), scene).length, 2);
});

test("a suggested character keeps the stand-in it replaces; a cinematic has no target", () => {
  const { scene } = applyOps(structuredClone(EMPTY_SCENE), [{ op: "add", object: { id: "robot", name: "robot", kind: "box", position: [0, 0, 0], behaviours: [{ type: "chase" }] } }], () => null);
  assert.deepEqual(cleanProposals([{ make: "model", prompt: "a red robot", target: "robot" }, { make: "cinematic", prompt: "fly in", target: "robot" }], scene), [
    { make: "model", prompt: "a red robot", target: "robot" },
    { make: "cinematic", prompt: "fly in" },
  ]);
});

test("Claude's answer on Kie: the tool call, or JSON as text; a cut-off one is refused", () => {
  assert.deepEqual(readAnswer({ content: [{ type: "text", text: "Sure" }, { type: "tool_use", input: { reply: "ok", ops: [] } }] }), { reply: "ok", ops: [] });
  assert.deepEqual(readAnswer({ content: [{ type: "text", text: 'Here:\n```json\n{"reply":"o}k","ops":[]}\n```\nDone {x}' }] }), { reply: "o}k", ops: [] });
  assert.throws(() => readAnswer({ stop_reason: "max_tokens", content: [] }), /too big/);
});

test("Kie's streamed answer: put together without the thinking; errors and broken-off answers are told apart", () => {
  const sse = (...d: object[]) => d.map((x) => `event: x\ndata: ${JSON.stringify(x)}  \n`).join("\n");
  const parts = [
    { type: "message_start", message: { usage: { input_tokens: 5 } } },
    { type: "content_block_start", index: 0, content_block: { type: "thinking" } },
    { type: "content_block_delta", index: 0, delta: { thinking: "{hm" } },
    { type: "content_block_start", index: 1, content_block: { type: "tool_use" } },
    { type: "content_block_delta", index: 1, delta: { partial_json: '{"reply":"ok",' } },
    { type: "content_block_delta", index: 1, delta: { partial_json: '"ops":[]}' } },
  ];
  const whole = readStream(sse(...parts, { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 9 } }));
  assert.deepEqual(readAnswer(whole), { reply: "ok", ops: [] });
  assert.deepEqual(whole.usage, { input_tokens: 5, output_tokens: 9 });
  assert.equal(readStream(sse(...parts)).code, 500);
  assert.equal(readStream('{"code":401,"msg":"no"}').code, 401);
  assert.equal(readStream('{"type":"error","error":{"message":"Internal error"}}').msg, "Internal error");
});
