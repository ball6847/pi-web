import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { nextAgentMenuIndex, orderAgentChoices } = await jiti.import("./agent-menu.ts");

const choice = (id, kind) => ({ id, name: id, label: id, description: id, kind, source: kind, hasInstructions: false });

test("orders built-in agent choices before custom ones while preserving each group", () => {
  const ordered = orderAgentChoices([
    choice("preset:a", "custom"),
    choice("builtin:configured", "builtin"),
    choice("profile:b", "custom"),
    choice("builtin:read-only", "builtin"),
  ]);
  assert.deepEqual(ordered.map((agent) => agent.id), [
    "builtin:configured",
    "builtin:read-only",
    "preset:a",
    "profile:b",
  ]);
});

test("menu keyboard navigation wraps arrows and supports Home and End", () => {
  assert.equal(nextAgentMenuIndex("ArrowDown", -1, 3), 0);
  assert.equal(nextAgentMenuIndex("ArrowDown", 0, 3), 1);
  assert.equal(nextAgentMenuIndex("ArrowDown", 2, 3), 0);
  assert.equal(nextAgentMenuIndex("ArrowUp", -1, 3), 2);
  assert.equal(nextAgentMenuIndex("ArrowUp", 0, 3), 2);
  assert.equal(nextAgentMenuIndex("ArrowUp", 1, 3), 0);
  assert.equal(nextAgentMenuIndex("Home", 2, 3), 0);
  assert.equal(nextAgentMenuIndex("End", 0, 3), 2);
  assert.equal(nextAgentMenuIndex("Enter", 1, 3), null);
  assert.equal(nextAgentMenuIndex("ArrowDown", 0, 0), null);
});
