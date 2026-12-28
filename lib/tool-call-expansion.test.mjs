import assert from "node:assert/strict";
import test from "node:test";

import {
  clearExpandedToolCalls,
  isToolCallExpanded,
  setToolCallExpanded,
  toolCallExpansionOverride,
} from "./tool-call-expansion.ts";

test("remembers expanded tool calls across remounts by toolCallId", () => {
  clearExpandedToolCalls();
  assert.equal(isToolCallExpanded("call_1"), false);

  setToolCallExpanded("call_1", true);
  assert.equal(isToolCallExpanded("call_1"), true);
  assert.equal(isToolCallExpanded("call_2"), false);

  setToolCallExpanded("call_1", false);
  assert.equal(isToolCallExpanded("call_1"), false);
  assert.equal(toolCallExpansionOverride("call_1"), false);
});

test("remembers a manual collapse after an expand", () => {
  clearExpandedToolCalls();
  setToolCallExpanded("call_1", true);
  assert.equal(toolCallExpansionOverride("call_1"), true);

  setToolCallExpanded("call_1", false);
  assert.equal(toolCallExpansionOverride("call_1"), false);
  assert.equal(isToolCallExpanded("call_1"), false);

  clearExpandedToolCalls();
  assert.equal(toolCallExpansionOverride("call_1"), undefined);
});

test("reports no override for a tool call the user has not touched", () => {
  clearExpandedToolCalls();
  assert.equal(toolCallExpansionOverride("call_untouched"), undefined);
  assert.equal(isToolCallExpanded("call_untouched"), false);
});

test("ignores tool calls without an id", () => {
  clearExpandedToolCalls();
  setToolCallExpanded(undefined, true);
  setToolCallExpanded(undefined, false);
  assert.equal(isToolCallExpanded(undefined), false);
  assert.equal(toolCallExpansionOverride(undefined), undefined);
});
