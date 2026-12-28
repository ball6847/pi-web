import { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Tabs from "@radix-ui/react-tabs";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { moveLaneInBoard, nextCardNumber, removeLaneFromBoard } from "../../lib/board";
import { usePatchBoard } from "../../lib/boards-data";
import type { Board, Lane } from "../../types";

/**
 * Text fields are buffered locally and only enter the cache through the
 * blur mutation, so the mutation's rollback snapshot holds the last
 * persisted value — a failed save visibly restores it (F-013) and no
 * per-keystroke cache patch re-renders the board (F-012). The dialog is a
 * per-field blur-commit surface, not a submit form, so it keeps local
 * state rather than RHF; emptiness is guarded before a commit.
 */
export function BoardConfigDialog(props: { open: boolean; board: Board; onClose: () => void }) {
  const { board } = props;
  const patchBoardMut = usePatchBoard();
  const [configTab, setConfigTab] = useState("general");
  const [newLaneName, setNewLaneName] = useState("");
  const [prefixDraft, setPrefixDraft] = useState(board.prefix);
  const [noticeDraft, setNoticeDraft] = useState(board.noticeTemplate);
  const [reminderDraft, setReminderDraft] = useState(String(board.reminderTurns));
  const [laneDrafts, setLaneDrafts] = useState<Record<string, { name: string; instructions: string }>>({});
  // (Re)seed the general drafts each time the dialog opens for a board.
  const seededForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!props.open) {
      seededForRef.current = null;
      return;
    }
    const seedKey = `${board.id}:${props.open}`;
    if (seededForRef.current === seedKey) return;
    seededForRef.current = seedKey;
    setPrefixDraft(board.prefix);
    setNoticeDraft(board.noticeTemplate);
    setReminderDraft(String(board.reminderTurns));
    setLaneDrafts({});
    // The seededFor guard makes later board updates (a blur commit landing)
    // return early instead of overwriting drafts being typed.
  }, [props.open, board]);

  const laneDraft = (lane: Lane) =>
    laneDrafts[lane.id] ?? { name: lane.name, instructions: lane.instructions };
  const setLaneDraft = (lane: Lane, part: Partial<{ name: string; instructions: string }>) =>
    setLaneDrafts((drafts) => ({ ...drafts, [lane.id]: { ...laneDraft(lane), ...part } }));
  // Lanes as the user currently sees them (persisted + unsaved drafts), so
  // move/delete/add commits never resurrect a pre-draft name.
  const draftLanes = board.lanes.map((lane) => ({ ...lane, ...laneDraft(lane) }));

  function commitPrefix() {
    if (!prefixDraft || prefixDraft === board.prefix) {
      setPrefixDraft(board.prefix);
      return;
    }
    patchBoardMut.mutate(
      { boardId: board.id, patch: { prefix: prefixDraft } },
      { onError: () => setPrefixDraft(board.prefix) },
    );
  }
  function commitNotice() {
    if (noticeDraft === board.noticeTemplate) return;
    patchBoardMut.mutate(
      { boardId: board.id, patch: { noticeTemplate: noticeDraft } },
      { onError: () => setNoticeDraft(board.noticeTemplate) },
    );
  }
  function commitReminder() {
    const value = Number(reminderDraft);
    if (reminderDraft.trim() === "" || Number.isNaN(value)) {
      setReminderDraft(String(board.reminderTurns));
      return;
    }
    if (value === board.reminderTurns) return;
    patchBoardMut.mutate(
      { boardId: board.id, patch: { reminderTurns: value } },
      { onError: () => setReminderDraft(String(board.reminderTurns)) },
    );
  }
  function commitLaneName(lane: Lane) {
    const name = laneDraft(lane).name.trim();
    if (!name || name === lane.name) {
      setLaneDraft(lane, { name: lane.name });
      return;
    }
    patchBoardMut.mutate(
      {
        boardId: board.id,
        patch: { lanes: board.lanes.map((l) => (l.id === lane.id ? { ...l, name } : l)) },
      },
      { onError: () => setLaneDraft(lane, { name: lane.name }) },
    );
  }
  function commitLaneInstructions(lane: Lane) {
    const instructions = laneDraft(lane).instructions;
    if (instructions === lane.instructions) return;
    patchBoardMut.mutate(
      {
        boardId: board.id,
        patch: { lanes: board.lanes.map((l) => (l.id === lane.id ? { ...l, instructions } : l)) },
      },
      { onError: () => setLaneDraft(lane, { instructions: lane.instructions }) },
    );
  }

  return (
    <Dialog.Root open={props.open} onOpenChange={(open) => !open && props.onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="scrim center" />
        <Dialog.Content className="dialog config radix-dialog">
          <Dialog.Title className="dialog-title">Configure {board.name}</Dialog.Title>
          <Dialog.Close asChild>
            <button className="close dialog-close" aria-label="Close">
              <X size={16} />
            </button>
          </Dialog.Close>
          <Tabs.Root value={configTab} onValueChange={setConfigTab}>
            <Tabs.List className="config-tabs">
              <Tabs.Trigger className="config-tab" value="general">
                General
              </Tabs.Trigger>
              <Tabs.Trigger className="config-tab" value="lanes">
                Lanes
              </Tabs.Trigger>
            </Tabs.List>
            <Tabs.Content value="general">
              <div className="config-sec">Cards</div>
              <label className="config-row">
                Card prefix
                <input
                  className="mono-input"
                  value={prefixDraft}
                  maxLength={10}
                  onChange={(e) => setPrefixDraft(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
                  onBlur={commitPrefix}
                />
                <span className="mono">
                  {prefixDraft || board.prefix}-{nextCardNumber(board)} next
                </span>
              </label>
              <div className="config-sec">Notice to runs</div>
              <textarea
                className="desc-edit"
                rows={3}
                aria-label="Card line template"
                placeholder="Card line template — {cardKey} {title} {lane}"
                value={noticeDraft}
                onChange={(e) => setNoticeDraft(e.target.value)}
                onBlur={commitNotice}
              />
              <label className="config-row">
                Repeat every
                <input
                  className="mono-input sm"
                  type="number"
                  min={0}
                  max={100}
                  value={reminderDraft}
                  onChange={(e) => setReminderDraft(e.target.value)}
                  onBlur={commitReminder}
                />{" "}
                turns (0 = off)
              </label>
            </Tabs.Content>
            <Tabs.Content value="lanes">
              <div className="config-sec">Lanes</div>
              {board.lanes.map((lane, i) => (
                <div className="config-lane" key={lane.id}>
                  <div className="config-lane-head">
                    <span className="lane-dot" style={{ background: lane.color }} />
                    <input
                      value={laneDraft(lane).name}
                      aria-label="Lane name"
                      onChange={(e) => setLaneDraft(lane, { name: e.target.value })}
                      onBlur={() => commitLaneName(lane)}
                    />
                    <button
                      className="menu-btn"
                      aria-label={`Move ${lane.name} lane up`}
                      disabled={i === 0}
                      onClick={() => {
                        const nextBoard = moveLaneInBoard({ ...board, lanes: draftLanes }, lane.id, -1);
                        patchBoardMut.mutate({ boardId: board.id, patch: { lanes: nextBoard.lanes } });
                      }}
                    >
                      <ChevronUp size={14} />
                    </button>
                    <button
                      className="menu-btn"
                      aria-label={`Move ${lane.name} lane down`}
                      disabled={i === board.lanes.length - 1}
                      onClick={() => {
                        const nextBoard = moveLaneInBoard({ ...board, lanes: draftLanes }, lane.id, 1);
                        patchBoardMut.mutate({ boardId: board.id, patch: { lanes: nextBoard.lanes } });
                      }}
                    >
                      <ChevronDown size={14} />
                    </button>
                    {lane.id !== "backlog" && (
                      <button
                        className="menu-btn danger-text"
                        aria-label={`Delete ${lane.name} lane`}
                        onClick={() => {
                          const nextBoard = removeLaneFromBoard({ ...board, lanes: draftLanes }, lane.id);
                          // Cards in the deleted lane move to Backlog, so the
                          // server needs the moved cards alongside the lanes.
                          patchBoardMut.mutate({
                            boardId: board.id,
                            patch: { lanes: nextBoard.lanes, cards: nextBoard.cards },
                          });
                        }}
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>
                  <details>
                    <summary>Lane instructions</summary>
                    <textarea
                      className="desc-edit"
                      rows={3}
                      aria-label={`Lane instructions for ${lane.name}`}
                      placeholder="What a run must do while its card is here…"
                      value={laneDraft(lane).instructions}
                      onChange={(e) => setLaneDraft(lane, { instructions: e.target.value })}
                      onBlur={() => commitLaneInstructions(lane)}
                    />
                  </details>
                </div>
              ))}
              <div className="config-add">
                <input
                  aria-label="New lane name"
                  placeholder="New lane name"
                  value={newLaneName}
                  onChange={(e) => setNewLaneName(e.target.value)}
                />
                <button
                  className="ghost"
                  onClick={() => {
                    if (!newLaneName.trim()) return;
                    patchBoardMut.mutate({
                      boardId: board.id,
                      patch: {
                        lanes: [
                          ...draftLanes,
                          {
                            id: `lane-${Date.now()}`,
                            name: newLaneName.trim(),
                            color: "#86868b",
                            instructions: "",
                            description: "",
                          },
                        ],
                      },
                    });
                    setNewLaneName("");
                  }}
                >
                  Add lane
                </button>
              </div>
            </Tabs.Content>
          </Tabs.Root>
          <div className="dialog-actions">
            <button className="primary" onClick={props.onClose}>
              Close
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
