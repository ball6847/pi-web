import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const cssSource = await readFile(new URL("../app/settings.css", import.meta.url), "utf8");
const loginSource = await readFile(new URL("../app/login/page.tsx", import.meta.url), "utf8");

test("the trust dialog Settings › MCP opens stacks above Settings", () => {
  const zIndex = (selector) => Number(cssSource.match(new RegExp(`\\${selector} \\{[^}]*z-index: (\\d+);`))?.[1]);
  assert.ok(zIndex(".project-trust-backdrop") > zIndex(".settings-dialog-backdrop"));
});

test("closing Settings asks before discarding a model or sub-agent draft", async () => {
  const panelSource = await readFile(new URL("./SettingsPanel.tsx", import.meta.url), "utf8");
  // Every close path reaches onClose, which confirms while a mounted section is dirty.
  assert.match(
    panelSource,
    /if \(dirtySectionsRef\.current\.size > 0 && !window\.confirm\(t\("settings\.discardChanges"\)\)\) return;/,
  );
  assert.match(panelSource, /<ModelsConfig embedded cwd=\{cwd\} onClose=\{onClose\} onDirtyChange=\{reportModelsDirty\}/);
  assert.match(panelSource, /<AgentsConfig embedded[^>]*onDirtyChange=\{reportAgentsDirty\}/);
});

test("General settings offers one auto-expand switch per tool call category", async () => {
  const panelSource = await readFile(new URL("./SettingsPanel.tsx", import.meta.url), "utf8");
  assert.match(panelSource, /TOOL_CALL_AUTO_EXPAND_CATEGORIES\.map\(\(category\) => \(/);
  assert.match(panelSource, /setToolCallAutoExpandEnabled\(category, enabled\)/);
  for (const key of ["settings.autoExpand.imageRead", "settings.autoExpand.write", "settings.autoExpand.edit", "settings.autoExpand.applyPatch"]) {
    assert.ok(panelSource.includes(key), key);
  }
});

test("the auto-expand switch state comes from a storage re-read after a save attempt", async () => {
  const panelSource = await readFile(new URL("./SettingsPanel.tsx", import.meta.url), "utf8");
  assert.match(
    panelSource,
    /setToolCallAutoExpandEnabled\(category, enabled\);\n\s*setToolCallAutoExpand\(\(current\) => \(\{ \.\.\.current, \[category\]: isToolCallAutoExpandEnabled\(category\) \}\)\);/,
  );
  assert.doesNotMatch(panelSource, /\[category\]: enabled/);
});

test("signing out removes the stored drafts once the server signed out", async () => {
  const panelSource = await readFile(new URL("./SettingsPanel.tsx", import.meta.url), "utf8");
  assert.match(
    panelSource,
    /if \(!response\.ok\) throw new Error\([^\n]*\);\n(?:\s*\/\/[^\n]*\n)*\s*clearStoredDrafts\(\);\n\s*window\.location\.replace\("\/login"\);/,
  );
});

test("the login page returns only to a destination safeLoginDestination() accepts", () => {
  assert.match(loginSource, /safeLoginDestination\(destination, window\.location\.origin\)/);
});
