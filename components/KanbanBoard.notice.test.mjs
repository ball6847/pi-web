import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { BoardNotice } = await jiti.import("./KanbanBoard.tsx");
const h = React.createElement;
const noop = () => {};

function decode(html) {
  return html.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

const render = (error) => decode(renderToStaticMarkup(h(I18nProvider, null, h(BoardNotice, { error, onRetry: noop }))));

test("the board banner shows the server refusal text instead of the generic fallback", () => {
  const refusal = "This card is linked to another device; it may be read and commented on, but not edited or moved.";
  const html = render(refusal);
  assert.match(html, /role="alert"/);
  assert.ok(html.includes(refusal), "the server's refusal text is visible in the banner");
  assert.doesNotMatch(html, /Couldn't load or save the board\./);
});

test("the board banner falls back to the generic message when no server text exists", () => {
  assert.match(render(""), /Couldn't load or save the board\./);
  assert.match(render("   "), /Couldn't load or save the board\./);
});
