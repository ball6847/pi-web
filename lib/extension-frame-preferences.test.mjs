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
  visibleExtensionStatuses,
} = await jiti.import("./extension-frame-preferences.ts");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const React = await jiti.import("react");
const { ExtensionStatusBar } = await jiti.import("@/components/ExtensionStatusBar.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

const header = ["head"];
const footer = ["left      right"];
const statuses = [{ key: "status", text: "connected" }];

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
  assert.equal(visibleExtensionStatuses(true, statuses), statuses);
});

test("hiding the statuses passes none, while widgets and the footer stay", () => {
  assert.deepEqual(visibleExtensionStatuses(false, statuses), []);
  assert.equal(visibleExtensionStatuses(true, statuses), statuses);
  const render = (gatedStatuses) => renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ExtensionStatusBar, {
        statuses: gatedStatuses,
        widgets: [{ key: "usage", lines: ["42%"], placement: "aboveEditor" }],
        footer,
      }),
    ),
  );
  // Statuses on: the footer owns the text, only the widget triggers show.
  assert.doesNotMatch(render(visibleExtensionStatuses(true, statuses)), /connected/);
  assert.match(render(visibleExtensionStatuses(true, statuses)), /extension-widget-triggers/);
  // Statuses off: no status line, but the widget triggers and footer stay.
  assert.doesNotMatch(render(visibleExtensionStatuses(false, statuses)), /extension-status-line/);
  assert.doesNotMatch(render(visibleExtensionStatuses(false, statuses)), /connected/);
  assert.match(render(visibleExtensionStatuses(false, statuses)), /extension-widget-triggers/);
  assert.match(render(visibleExtensionStatuses(false, statuses)), /<pre class="extension-footer">/);
});
