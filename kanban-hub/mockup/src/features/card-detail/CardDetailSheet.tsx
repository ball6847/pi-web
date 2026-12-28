import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as Popover from "@radix-ui/react-popover";
import * as Tabs from "@radix-ui/react-tabs";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowRight,
  BellRing,
  CheckCheck,
  Copy,
  ImagePlus,
  Info,
  Link2,
  Link2Off,
  LoaderCircle,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Play,
  Trash2,
  X,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { keyOf, laneOf, nextLane } from "../../lib/board";
import { useAddComment, useBoards, useCardActions, usePatchCard } from "../../lib/boards-data";
import { useUiStore } from "../../lib/store";
import { CopyKeyChip } from "../../lib/ui/CopyKeyChip";
import { MarkdownField } from "../../lib/ui/MarkdownField";
import { readImageFilesAsDataUrls } from "../../lib/ui/read-image-files";
import { initials } from "../../lib/ui/text";
import { useSheetFocusTrap } from "../../lib/ui/useSheetFocusTrap";
import { useOpenCard } from "./useOpenCard";
import type { Board, Card } from "../../types";

export function CardDetailSheet(props: {
  copiedKey: string;
  onCopy: (board: Board, card: Card, e: { stopPropagation: () => void }) => void;
}) {
  const boardsQuery = useBoards();
  const boards = boardsQuery.data?.boards ?? [];
  const selected = useUiStore((s) => s.selected);
  const { closeCard } = useOpenCard();
  const patchCardMut = usePatchCard();
  const cardActions = useCardActions();
  const commentMut = useAddComment();
  const copyKey = props.onCopy;
  const copiedKey = props.copiedKey;

  const selectedBoard = selected ? (boards.find((b) => b.id === selected.boardId) ?? null) : null;
  const selectedCard =
    selectedBoard && selected ? (selectedBoard.cards.find((c) => c.id === selected.cardId) ?? null) : null;
  const selectedNextLane = selectedBoard && selectedCard ? nextLane(selectedBoard, selectedCard) : null;
  // Draft ownership is keyed by board AND card: the same card id on another
  // board is a different card (F-016).
  const selectedKey = selectedBoard && selectedCard ? `${selectedBoard.id}:${selectedCard.id}` : null;

  const [titleDraft, setTitleDraft] = useState("");
  const [descDraft, setDescDraft] = useState("");
  const [descEditing, setDescEditing] = useState(false);
  const [olderLoaded, setOlderLoaded] = useState(false);
  const [deleteArmed, setDeleteArmed] = useState(false);
  const [detailFull, setDetailFull] = useState(false);
  const [runSeconds, setRunSeconds] = useState(0);
  const [draftComment, setDraftComment] = useState("");
  const [commentImages, setCommentImages] = useState<string[]>([]);
  // The board:card the current comment draft (text + pending images) was
  // written under. The post handler refuses to submit a draft whose owner
  // is not the open card, so a draft can never land on the wrong card even
  // if a reset is ever missed.
  const draftCommentOwnerRef = useRef<string | null>(null);
  const commentFileRef = useRef<HTMLInputElement>(null);
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const detailSheetRef = useSheetFocusTrap<HTMLElement>(Boolean(selected));
  const lastCardKeyRef = useRef<string | null>(null);
  const deleteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const selectedStatus = selectedCard?.status;
  useEffect(() => {
    // Only a running session needs the 1s clock; other cards must not
    // re-render the whole sheet every second (F-010).
    if (!selected || selectedStatus !== "running") return;
    const timer = setInterval(() => setRunSeconds((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [selected, selectedStatus]);

  useEffect(
    () => () => {
      if (deleteTimerRef.current) clearTimeout(deleteTimerRef.current);
    },
    [],
  );

  useLayoutEffect(() => {
    if (!selectedCard || !selectedKey) {
      // Sheet closed: every per-card ephemeral value goes, so nothing from
      // the last card can leak into the next one that opens.
      if (lastCardKeyRef.current === null) return;
      lastCardKeyRef.current = null;
      if (deleteTimerRef.current) clearTimeout(deleteTimerRef.current);
      setRunSeconds(0);
      setTitleDraft("");
      setDescDraft("");
      setDescEditing(false);
      setOlderLoaded(false);
      setDeleteArmed(false);
      setDetailFull(false);
      setDraftComment("");
      setCommentImages([]);
      draftCommentOwnerRef.current = null;
      return;
    }
    if (lastCardKeyRef.current === selectedKey) return;
    lastCardKeyRef.current = selectedKey;
    if (deleteTimerRef.current) clearTimeout(deleteTimerRef.current);
    setRunSeconds(0);
    setTitleDraft(selectedCard.title);
    setDescDraft(selectedCard.desc);
    setDescEditing(false);
    setOlderLoaded(false);
    setDeleteArmed(false);
    setDetailFull(false);
    setDraftComment("");
    setCommentImages([]);
    draftCommentOwnerRef.current = null;
  }, [selectedCard, selectedKey]);

  function readImages(files: FileList | null, onImagesRead: (urls: string[]) => void) {
    if (!files?.length) return;
    readImageFilesAsDataUrls(files)
      .then(onImagesRead)
      .catch(() => undefined);
  }
  function moveCard(card: Card, laneId: string, beforeId?: string | null) {
    if (!selectedBoard) return;
    cardActions.moveCard(selectedBoard.id, card.id, laneId, beforeId);
  }
  function startSession(b: Board, card: Card) {
    cardActions.startSession(b, card);
  }
  function linkToggle(b: Board, card: Card) {
    cardActions.linkToggle(b, card);
  }
  function deleteCard(b: Board, card: Card) {
    cardActions.deleteCard(b.id, card.id);
    if (selected?.cardId === card.id && selected?.boardId === b.id) closeCard();
  }

  return (
    <AnimatePresence>
      {selectedCard && selectedBoard && (
        <div className="scrim" onClick={closeCard}>
          <motion.aside
            ref={detailSheetRef}
            role="dialog"
            aria-modal="true"
            aria-label={`Card ${keyOf(selectedBoard, selectedCard)}`}
            tabIndex={-1}
            className={detailFull ? "detail full" : "detail"}
            initial={{ x: 56, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: 56, opacity: 0 }}
            transition={{ duration: 0.24, ease: "easeOut" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="detail-head">
              <CopyKeyChip
                cardKey={keyOf(selectedBoard, selectedCard)}
                copied={copiedKey === keyOf(selectedBoard, selectedCard)}
                color={laneOf(selectedBoard, selectedCard.lane).color}
                onCopy={(e) => copyKey(selectedBoard, selectedCard, e)}
              />
              <span className="detail-lane">
                <span
                  className="lane-dot"
                  style={{ background: laneOf(selectedBoard, selectedCard.lane).color }}
                />
                {laneOf(selectedBoard, selectedCard.lane).name}
              </span>
              <span className="detail-head-spacer" />
              <Popover.Root>
                <Popover.Trigger asChild>
                  <button className="menu-btn" title="Card details" aria-label="Card details">
                    <Info size={15} />
                  </button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content className="details-pop" side="bottom" align="end" sideOffset={8}>
                    <div className="details-pop-title">Details</div>
                    <div className="details-row">
                      <span>Board</span>
                      <b>{selectedBoard.name}</b>
                    </div>
                    <div className="details-row">
                      <span>Card</span>
                      <b className="mono">{selectedCard.id}</b>
                    </div>
                    <div className="details-row">
                      <span>Session</span>
                      <b>{selectedCard.session?.title ?? "None"}</b>
                    </div>
                    <div className="details-row">
                      <span>Device</span>
                      <b>{selectedCard.session?.deviceId ?? "—"}</b>
                    </div>
                    <div className="details-row">
                      <span>Updated</span>
                      <b>{selectedCard.at} ago</b>
                    </div>
                    <Popover.Arrow className="tooltip-arrow" />
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
              <button
                className="menu-btn"
                title={detailFull ? "Back to sheet" : "Expand full"}
                aria-label={detailFull ? "Back to sheet" : "Expand full"}
                onClick={() => setDetailFull(!detailFull)}
              >
                {detailFull ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              </button>
              <button className="close static" onClick={closeCard} aria-label="Close">
                <X size={16} />
              </button>
            </div>
            <div className="detail-body">
              <input
                className="title-field"
                value={titleDraft}
                aria-label="Card title"
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={() =>
                  titleDraft.trim() &&
                  patchCardMut.mutate({
                    boardId: selectedBoard.id,
                    cardId: selectedCard.id,
                    patch: { title: titleDraft.trim() },
                  })
                }
              />
              <div className="detail-meta-line">
                {selectedCard.session
                  ? `${selectedCard.session.harness} · ${selectedCard.session.deviceId} · ${selectedCard.session.title} · ${selectedCard.at}`
                  : `No session linked · ${selectedCard.at}`}
              </div>
              {selectedCard.status === "running" && (
                <div className="live-banner running">
                  <LoaderCircle size={15} className="spin" />
                  <span>Session is running</span>
                  <span className="live-elapsed">
                    {Math.floor(runSeconds / 60)}:{String(runSeconds % 60).padStart(2, "0")}
                  </span>
                  <span className="live-bar">
                    <span style={{ width: `${18 + (runSeconds % 40)}%` }} />
                  </span>
                </div>
              )}
              {selectedCard.status === "awaiting" && (
                <div className="live-banner awaiting">
                  <BellRing size={15} />
                  <span>Session is waiting for your input</span>
                  <button className="live-action" onClick={() => startSession(selectedBoard, selectedCard)}>
                    Open session
                  </button>
                </div>
              )}
              {selectedCard.status === "unread" && (
                <div className="live-banner unread">
                  <span className="mini-dot" />
                  <span>New activity in this session</span>
                  <button
                    className="live-action"
                    onClick={() => cardActions.markAsRead(selectedBoard.id, selectedCard.id)}
                  >
                    <CheckCheck size={13} /> Mark as read
                  </button>
                </div>
              )}
              <div className="detail-primary">
                {selectedNextLane && (
                  <button
                    className="primary icon-btn"
                    onClick={() => moveCard(selectedCard, selectedNextLane.id)}
                  >
                    Move to {selectedNextLane.name}
                    <ArrowRight size={14} />
                  </button>
                )}
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger asChild>
                    <button className="ghost icon-btn" aria-label="More actions">
                      <MoreHorizontal size={15} /> More
                    </button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content className="card-menu radix" sideOffset={6} align="end">
                      <DropdownMenu.Item
                        className="menu-item"
                        onSelect={() => startSession(selectedBoard, selectedCard)}
                      >
                        <Play size={13} /> {selectedCard.session ? "Open session" : "Start session"}
                      </DropdownMenu.Item>
                      <DropdownMenu.Item
                        className="menu-item"
                        onSelect={() => linkToggle(selectedBoard, selectedCard)}
                      >
                        {selectedCard.session ? (
                          <>
                            <Link2Off size={13} /> Unlink session
                          </>
                        ) : (
                          <>
                            <Link2 size={13} /> Link this session
                          </>
                        )}
                      </DropdownMenu.Item>
                      <DropdownMenu.Item
                        className="menu-item"
                        onSelect={(e) => copyKey(selectedBoard, selectedCard, e)}
                      >
                        <Copy size={13} /> Copy key {keyOf(selectedBoard, selectedCard)}
                      </DropdownMenu.Item>
                      <DropdownMenu.Separator className="menu-sep" />
                      <DropdownMenu.Item
                        className="menu-item menu-danger"
                        onSelect={() => {
                          if (deleteArmed) deleteCard(selectedBoard, selectedCard);
                          else {
                            setDeleteArmed(true);
                            if (deleteTimerRef.current) clearTimeout(deleteTimerRef.current);
                            deleteTimerRef.current = setTimeout(() => setDeleteArmed(false), 3000);
                          }
                        }}
                      >
                        <Trash2 size={13} /> {deleteArmed ? "Confirm delete?" : "Delete card"}
                      </DropdownMenu.Item>
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              </div>
              <div className="lane-steps" role="group" aria-label="Move to lane">
                {selectedBoard.lanes.map((lane, i) => {
                  const currentLaneIndex = selectedBoard.lanes.findIndex((l) => l.id === selectedCard.lane);
                  const stepState =
                    i < currentLaneIndex ? "done" : i === currentLaneIndex ? "current" : "todo";
                  return (
                    <button
                      key={lane.id}
                      className={`lane-step ${stepState}`}
                      onClick={() => moveCard(selectedCard, lane.id)}
                    >
                      <span
                        className="lane-step-bar"
                        style={stepState !== "todo" ? { background: lane.color } : undefined}
                      />
                      <span className="lane-step-name">{lane.name}</span>
                    </button>
                  );
                })}
              </div>
              <h3>Description</h3>
              {descEditing ? (
                <>
                  <MarkdownField
                    value={descDraft}
                    onChange={setDescDraft}
                    rows={10}
                    placeholder="Describe the work… Markdown works here"
                  />
                  <div className="dialog-actions start">
                    <button
                      className="ghost"
                      onClick={() => {
                        setDescDraft(selectedCard.desc);
                        setDescEditing(false);
                      }}
                    >
                      Cancel
                    </button>
                    <button
                      className="primary"
                      onClick={() => {
                        patchCardMut.mutate({
                          boardId: selectedBoard.id,
                          cardId: selectedCard.id,
                          patch: { desc: descDraft },
                        });
                        setDescEditing(false);
                      }}
                    >
                      Save
                    </button>
                  </div>
                </>
              ) : (
                <div
                  className="desc editable markdown"
                  title="Click to edit"
                  onClick={() => setDescEditing(true)}
                >
                  {selectedCard.desc ? (
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{selectedCard.desc}</ReactMarkdown>
                  ) : (
                    "No description yet — click to add one."
                  )}
                </div>
              )}
              <Tabs.Root defaultValue="comments" className="detail-tabs-root">
                <Tabs.List className="detail-tabs" aria-label="Comments and activity">
                  <Tabs.Trigger className="detail-tab" value="comments">
                    Comments <span className="tab-count">{selectedCard.comments.length}</span>
                  </Tabs.Trigger>
                  <Tabs.Trigger className="detail-tab" value="activity">
                    Activity <span className="tab-count">{selectedCard.activity.length}</span>
                  </Tabs.Trigger>
                </Tabs.List>
                <Tabs.Content value="comments" className="detail-tab-panel">
                  {selectedCard.comments.length === 0 && (
                    <p className="hint">No comments yet. Write the first one below.</p>
                  )}
                  {selectedCard.comments.map((cmt, i) => (
                    <div className="comment" key={`c${i}`}>
                      <div className="comment-head">
                        <span className="avatar sm">{initials(cmt.who)}</span>
                        {cmt.who} · {cmt.at}
                        {cmt.who === "ball" && (
                          <button
                            className="comment-del"
                            title="Delete comment"
                            aria-label="Delete comment"
                            onClick={() => cardActions.deleteComment(selectedBoard, selectedCard, i)}
                          >
                            <X size={13} />
                          </button>
                        )}
                      </div>
                      <div className="comment-body">{cmt.body}</div>
                      {cmt.images?.map((src) => (
                        <img
                          key={src}
                          className="comment-img"
                          src={src}
                          alt="Attached"
                          width={1200}
                          height={800}
                          loading="lazy"
                        />
                      ))}
                    </div>
                  ))}
                </Tabs.Content>
                <Tabs.Content value="activity" className="detail-tab-panel">
                  {selectedCard.activity.map((event, i) => (
                    <div className="timeline-activity" key={`a${i}`}>
                      <span className="timeline-dot" />
                      <span className="activity-text">{event.text}</span>
                      <span className="activity-time">{event.at}</span>
                    </div>
                  ))}
                  {!olderLoaded && selectedCard.activity.length > 1 && (
                    <button className="linklike" onClick={() => setOlderLoaded(true)}>
                      Load older activity
                    </button>
                  )}
                  {olderLoaded && (
                    <div className="timeline-activity">
                      <span className="timeline-dot" />
                      <span className="activity-text">Created in Backlog</span>
                      <span className="activity-time">3d</span>
                    </div>
                  )}
                </Tabs.Content>
              </Tabs.Root>
            </div>
            <form
              className="composer detail-composer"
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                if (!draftComment.trim()) return;
                // Belt-and-braces with the per-card reset: a draft written
                // under another card is dropped, never posted here.
                if (draftCommentOwnerRef.current !== selectedKey) {
                  setDraftComment("");
                  setCommentImages([]);
                  draftCommentOwnerRef.current = null;
                  return;
                }
                commentMut.mutate(
                  {
                    boardId: selectedBoard.id,
                    cardId: selectedCard.id,
                    body: draftComment.trim(),
                    images: commentImages,
                  },
                  {
                    // Clear only once the post lands: a failed save keeps
                    // the draft (the mutation error notice explains why).
                    onSuccess: () => {
                      setDraftComment("");
                      setCommentImages([]);
                      draftCommentOwnerRef.current = null;
                      if (commentRef.current) commentRef.current.style.height = "auto";
                    },
                  },
                );
              }}
            >
              <div className="comment-box">
                <textarea
                  ref={commentRef}
                  rows={1}
                  aria-label="Add a comment"
                  placeholder="Add a comment…"
                  value={draftComment}
                  onChange={(e) => {
                    draftCommentOwnerRef.current = selectedKey;
                    setDraftComment(e.target.value);
                  }}
                  onInput={(e) => {
                    const el = e.currentTarget;
                    el.style.height = "auto";
                    el.style.height = `${Math.min(el.scrollHeight, 150)}px`;
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                      e.preventDefault();
                      e.currentTarget.form?.requestSubmit();
                    }
                  }}
                />
                {commentImages.length > 0 && (
                  <div className="attach-row">
                    {commentImages.map((src, i) => (
                      <span className="attach-thumb" key={src.slice(0, 40) + i}>
                        <img src={src} alt="Attachment" width={1200} height={800} />
                        <button
                          type="button"
                          aria-label="Remove attachment"
                          onClick={() => setCommentImages((imgs) => imgs.filter((_, j) => j !== i))}
                        >
                          <X size={11} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="comment-actions">
                  <button
                    type="button"
                    className="menu-btn"
                    title="Attach image"
                    aria-label="Attach image"
                    onClick={() => commentFileRef.current?.click()}
                  >
                    <ImagePlus size={15} />
                  </button>
                  <input
                    ref={commentFileRef}
                    type="file"
                    accept="image/*"
                    multiple
                    hidden
                    onChange={(e) => {
                      // Capture the owner now: if the card changes before
                      // the async read resolves, the images are dropped
                      // instead of landing on the next card (F-016).
                      const ownerAtAttach = selectedKey;
                      draftCommentOwnerRef.current = ownerAtAttach;
                      readImages(e.target.files, (urls) => {
                        if (lastCardKeyRef.current !== ownerAtAttach) return;
                        if (draftCommentOwnerRef.current !== ownerAtAttach) return;
                        setCommentImages((imgs) => [...imgs, ...urls]);
                      });
                      e.target.value = "";
                    }}
                  />
                  <span className="comment-hint">Enter = new line · ⌘/Ctrl+Enter = post</span>
                  <button className="primary" type="submit">
                    Post
                  </button>
                </div>
              </div>
            </form>
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}
