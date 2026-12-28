import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  disabledToolEntries,
  excludeToolsOption,
  loadDisabledTools,
  parseDisabledTools,
  unionExcludeTools,
  PI_WEB_TOOL_NAMES,
} = await jiti.import("./disabled-tools.ts");
const { SUBAGENT_CONTROL_TOOL_NAMES } = await jiti.import("./subagents.ts");

function silenceWarnings(t, collected = []) {
  const previous = console.warn;
  console.warn = (message) => collected.push(String(message));
  t.after(() => {
    console.warn = previous;
  });
  return collected;
}

function settingsFile(t, content) {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-disabled-tools-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const settingsPath = join(dir, "settings.json");
  if (content !== undefined) writeFileSync(settingsPath, content);
  return settingsPath;
}

test("pi-web tool names are the subagent controls plus kanban", () => {
  assert.deepEqual(PI_WEB_TOOL_NAMES, [...SUBAGENT_CONTROL_TOOL_NAMES, "kanban"]);
});

test("valid names and patterns pass through in order, deduped and trimmed", (t) => {
  const warnings = silenceWarnings(t);
  assert.deepEqual(
    parseDisabledTools(["fixture_hidden_tool", "mcp__docs__*", " fixture_hidden_tool ", "other_tool"]),
    ["fixture_hidden_tool", "mcp__docs__*", "other_tool"],
  );
  assert.equal(warnings.length, 0);
});

test("pi-web's own tools are dropped with a warning naming each one", (t) => {
  const warnings = silenceWarnings(t);
  assert.deepEqual(
    parseDisabledTools(["Agent", "fixture_hidden_tool", "kanban", "get_subagent_result", "steer_subagent", "stop_subagent"]),
    ["fixture_hidden_tool"],
  );
  assert.equal(warnings.length, 5);
  for (const name of PI_WEB_TOOL_NAMES) {
    assert.ok(warnings.some((warning) => warning.includes(name) && warning.includes("has no effect")), name);
  }
});

test("patterns matching a pi-web tool are dropped with a warning naming the tool", (t) => {
  const warnings = silenceWarnings(t);
  assert.deepEqual(parseDisabledTools(["*", "kan*", "Agent*", "*subagent*", "fixture_*", "mcp__*"]), ["fixture_*", "mcp__*"]);
  assert.equal(warnings.length, 4);
  assert.ok(warnings.some((warning) => warning.includes("kanban")), warnings.join(" | "));
  assert.ok(warnings.some((warning) => warning.includes("Agent")), warnings.join(" | "));
  assert.ok(warnings.some((warning) => warning.includes("get_subagent_result")), warnings.join(" | "));
});

test("non-string and empty entries are skipped with a warning", (t) => {
  const warnings = silenceWarnings(t);
  assert.deepEqual(parseDisabledTools([42, null, "", "  ", "real_tool"]), ["real_tool"]);
  assert.equal(warnings.length, 4);
});

test("wrong-typed config reads as no disabled tools, without warnings", async (t) => {
  const warnings = silenceWarnings(t);
  for (const settings of [
    {},
    { piWeb: null },
    { piWeb: "nope" },
    { piWeb: {} },
    { piWeb: { disabledTools: null } },
    { piWeb: { disabledTools: "fixture_hidden_tool" } },
    { piWeb: { disabledTools: {} } },
  ]) {
    const settingsPath = settingsFile(t, JSON.stringify(settings));
    assert.deepEqual(await loadDisabledTools(settingsPath), [], JSON.stringify(settings));
  }
  assert.equal(warnings.length, 0);
});

test("a missing settings file reads as no disabled tools", async (t) => {
  const warnings = silenceWarnings(t);
  assert.deepEqual(await loadDisabledTools(settingsFile(t, undefined)), []);
  assert.equal(warnings.length, 0);
});

test("an unparseable settings file warns once and reads as no disabled tools", async (t) => {
  const warnings = silenceWarnings(t);
  assert.deepEqual(await loadDisabledTools(settingsFile(t, "{ not json")), []);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /disabledTools/);
});

test("a settings file that is not an object warns once and reads as no disabled tools", async (t) => {
  const warnings = silenceWarnings(t);
  for (const content of ["[]", "\"x\""]) {
    assert.deepEqual(await loadDisabledTools(settingsFile(t, content)), [], content);
  }
  assert.equal(warnings.length, 2);
});

test("loadDisabledTools reads the list from a settings file and leaves it untouched", async (t) => {
  silenceWarnings(t);
  const before = JSON.stringify({ defaultModel: "m", piWeb: { disabledTools: ["fixture_hidden_tool"] } }, null, 2);
  const settingsPath = settingsFile(t, before);
  assert.deepEqual(await loadDisabledTools(settingsPath), ["fixture_hidden_tool"]);
  assert.equal(readFileSync(settingsPath, "utf8"), before);
});

test("disabledToolEntries returns the raw entries only when the shape is right", () => {
  assert.deepEqual(disabledToolEntries({}), []);
  assert.deepEqual(disabledToolEntries({ piWeb: [] }), []);
  assert.deepEqual(disabledToolEntries({ piWeb: { disabledTools: "x" } }), []);
  assert.deepEqual(disabledToolEntries({ piWeb: { disabledTools: ["a", 1] } }), ["a", 1]);
});

test("excludeToolsOption adds the option only when the list is non-empty", () => {
  assert.deepEqual(excludeToolsOption(["Agent"], ["fixture_hidden_tool"]), { excludeTools: ["Agent", "fixture_hidden_tool"] });
  assert.deepEqual(excludeToolsOption(["Agent"], []), {});
  assert.deepEqual(excludeToolsOption(undefined, []), {});
});

test("unionExcludeTools keeps the existing denylist and appends new names once", () => {
  assert.deepEqual(unionExcludeTools(["Agent", "mcp__*"], ["fixture_hidden_tool", "Agent"]), ["Agent", "mcp__*", "fixture_hidden_tool"]);
  assert.deepEqual(unionExcludeTools(undefined, ["fixture_hidden_tool"]), ["fixture_hidden_tool"]);
  assert.deepEqual(unionExcludeTools(["read"], []), ["read"]);
  assert.deepEqual(unionExcludeTools(undefined, []), []);
});
