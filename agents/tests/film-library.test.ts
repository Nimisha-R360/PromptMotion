// AI films · Characters library: what the film director reads when the message mentions "@Name".
import { test } from "node:test";
import assert from "node:assert/strict";
import { withLibrary } from "@backend/lib/film/library";

test("a message without library characters reaches the director unchanged", () => {
  assert.equal(withLibrary("A film about a lighthouse", []), "A film about a lighthouse");
});

test("mentioned library characters are added with their exact names and saved looks", () => {
  const out = withLibrary("@Zephyr waves hello", [{ characterId: "c1", name: "Zephyr", version: 2, identity: "a young man with a sleek grey coat", file: null }]);
  assert.ok(out.startsWith("@Zephyr waves hello\n\n"));
  assert.match(out, /^- Zephyr: a young man with a sleek grey coat$/m);
});
