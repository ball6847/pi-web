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
  visibleExtensionWidgets,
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

test("hiding the statuses clears the status row, while the footer stays", () => {
  assert.deepEqual(visibleExtensionStatuses(false, statuses), []);
  assert.equal(visibleExtensionStatuses(true, statuses), statuses);
  const widgets = [{ key: "usage", lines: ["42%"], placement: "aboveEditor" }];
  assert.deepEqual(visibleExtensionWidgets(false, widgets), []);
  assert.equal(visibleExtensionWidgets(true, widgets), widgets);
  const render = (showStatuses, showFooter = showStatuses) => renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ExtensionStatusBar, {
        statuses: visibleExtensionStatuses(showStatuses, statuses),
        widgets: visibleExtensionWidgets(showStatuses, widgets),
        footer: visibleExtensionFooter(showFooter, footer),
      }),
    ),
  );
  // All on: the footer owns the text, only the widget triggers show.
  assert.doesNotMatch(render(true), /connected/);
  assert.match(render(true), /extension-widget-triggers/);
  // Statuses off: no status line and no triggers, but the footer stays.
  assert.doesNotMatch(render(false, true), /extension-status-line/);
  assert.doesNotMatch(render(false, true), /connected/);
  assert.doesNotMatch(render(false, true), /extension-widget-triggers/);
  assert.match(render(false, true), /<pre class="extension-footer">/);
  // Statuses and footer both off: the shelf renders nothing at all.
  assert.equal(
    renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(ExtensionStatusBar, {
          statuses: visibleExtensionStatuses(false, statuses),
          widgets: visibleExtensionWidgets(false, widgets),
          footer: visibleExtensionFooter(false, footer),
        })
    )),
    "",
  );
});
