import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const {
  visibleExtensionFooter,
  visibleExtensionHeader,
} = await jiti.import("./extension-frame-preferences.ts");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const React = await jiti.import("react");
const { ExtensionStatusBar } = await jiti.import("@/components/ExtensionStatusBar.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

const header = ["head"];
const footer = ["left      right"];

test("both on passes the frames through unchanged", () => {
  assert.equal(visibleExtensionHeader(true, header), header);
  assert.equal(visibleExtensionFooter(true, footer), footer);
});

test("each switch hides only its own frame", () => {
  assert.equal(visibleExtensionHeader(false, header), null);
  assert.equal(visibleExtensionFooter(true, footer), footer);
  assert.equal(visibleExtensionHeader(true, header), header);
  assert.equal(visibleExtensionFooter(false, footer), null);
});

test("restoring the switch brings the current frame back", () => {
  assert.equal(visibleExtensionHeader(false, header), null);
  assert.equal(visibleExtensionHeader(true, header), header);
  assert.equal(visibleExtensionFooter(false, footer), null);
  assert.equal(visibleExtensionFooter(true, footer), footer);
});

test("a hidden footer passes null, so extension status cells show again", () => {
  const render = (gatedFooter) => renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ExtensionStatusBar, {
        statuses: [{ key: "status", text: "connected" }],
        footer: gatedFooter,
      }),
    ),
  );
  // Footer on: the custom footer owns the statuses, none show as cells.
  assert.doesNotMatch(render(visibleExtensionFooter(true, footer)), /connected/);
  // Footer off: null restores the ordinary status line.
  assert.match(render(visibleExtensionFooter(false, footer)), /extension-status-line/);
  assert.match(render(visibleExtensionFooter(false, footer)), /connected/);
});

test("hiding the header leaves the footer and statuses alone", () => {
  assert.equal(visibleExtensionHeader(false, header), null);
  assert.equal(visibleExtensionFooter(true, footer), footer);
});
