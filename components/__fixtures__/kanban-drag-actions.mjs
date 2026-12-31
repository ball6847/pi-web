// Capturing stand-ins for the board's mutation module in drag-wiring tests.
export const calls = [];
export function resetKanbanDragCalls() { calls.length = 0; }
const record = (name) => (...args) => { calls.push([name, ...args]); return null; };
export const kanbanAddCard = record("kanbanAddCard");
export const kanbanAddLane = record("kanbanAddLane");
export const kanbanDeleteCard = record("kanbanDeleteCard");
export const kanbanDeleteLane = record("kanbanDeleteLane");
export const kanbanEditLane = record("kanbanEditLane");
export const kanbanLinkCard = record("kanbanLinkCard");
export const kanbanMoveCard = (...args) => { calls.push(["kanbanMoveCard", ...args]); return { id: args[2] }; };
export const kanbanMoveLane = record("kanbanMoveLane");
export const kanbanReorderLane = (...args) => { calls.push(["kanbanReorderLane", ...args]); return {}; };
export const kanbanRenameLane = record("kanbanRenameLane");
export const kanbanSetCardPrefix = record("kanbanSetCardPrefix");
export const kanbanSetNotice = record("kanbanSetNotice");
export const kanbanUnlinkCard = record("kanbanUnlinkCard");
export const kanbanUpdateCard = record("kanbanUpdateCard");
export function useKanbanBoardStatus() { return { status: "ready", retry() {} }; }
