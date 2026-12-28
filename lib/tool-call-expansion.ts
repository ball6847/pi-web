/**
 * Remembers the manual expansion choice for tool-call cards, keyed by toolCallId.
 * A recorded choice is true for expanded and false for collapsed. No record means
 * the user has not touched the card, and the caller uses its own default.
 *
 * A streaming assistant message is rendered from the streaming store, then re-rendered
 * from `messages` after `message_end`, and moves into Process details when the run
 * ends. Each of those hops remounts `ToolCallBlock`, and so does the session file's
 * read when the message's key cannot pass to its entry (lib/message-keys.ts), as in
 * a run longer than the first page; otherwise the read keeps the card mounted. Plain
 * component state would lose the choice on remount. Keeping the choices outside
 * React lets the remounted card start from the recorded choice without threading
 * state through every message component.
 */
const expansionOverrides = new Map<string, boolean>();

export function toolCallExpansionOverride(toolCallId: string | undefined): boolean | undefined {
  if (!toolCallId) return undefined;
  return expansionOverrides.get(toolCallId);
}

export function isToolCallExpanded(toolCallId: string | undefined): boolean {
  return toolCallExpansionOverride(toolCallId) === true;
}

export function setToolCallExpanded(toolCallId: string | undefined, expanded: boolean): void {
  if (!toolCallId) return;
  expansionOverrides.set(toolCallId, expanded);
}

export function clearExpandedToolCalls(): void {
  expansionOverrides.clear();
}
