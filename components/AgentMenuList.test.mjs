import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { AgentMenuList } = await jiti.import("./AgentMenuList.tsx");

test("renders the agent menu with radio semantics, selection state and viewport bounds", () => {
  const choices = [
    { id: "builtin:configured", name: "configured", label: "From settings", description: "Follow the tools enabled in settings", kind: "builtin", source: "builtin", toolPreset: "configured", hasInstructions: false },
    { id: "preset:long", name: "long", label: "A very long custom agent label that must wrap instead of overflowing", description: "A long description that also wraps inside the menu without pushing past the viewport edge on narrow screens", kind: "custom", source: "preset", hasInstructions: true },
  ];
  const html = renderToStaticMarkup(React.createElement(AgentMenuList, {
    choices,
    selectedAgentId: "preset:long",
    onOptionClick() {},
    onKeyDown() {},
    menuRef: { current: null },
    isMobile: false,
  }));

  assert.match(html, /role="menu"/);
  assert.match(html, /aria-label="Agent"/);
  assert.equal((html.match(/role="menuitemradio"/g) ?? []).length, 2);
  assert.match(html, /aria-checked="false"/);
  assert.match(html, /aria-checked="true"/);
  assert.match(html, /max-height:min\(320px/);
  assert.match(html, /overflow-y:auto/);
  assert.match(html, /max-width:calc\(100vw - 16px\)/);
  assert.match(html, /width:min\(360px, calc\(100vw - 24px\)\)/);
  assert.match(html, /overflow-wrap:anywhere/);
  assert.match(html, /white-space:normal/);
});
