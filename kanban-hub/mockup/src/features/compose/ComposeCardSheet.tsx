import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ChevronDown, Maximize2, Minimize2, X } from "lucide-react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useCreateCard } from "../../lib/boards-data";
import { MarkdownField } from "../../lib/ui/MarkdownField";
import { useSheetFocusTrap } from "../../lib/ui/useSheetFocusTrap";
import type { Board } from "../../types";

const cardSchema = z.object({
  title: z.string().min(1, "Give the card a title"),
  desc: z.string().optional(),
  lane: z.string().min(1),
});
type CardValues = z.infer<typeof cardSchema>;

export function ComposeCardSheet(props: {
  open: boolean;
  board: Board;
  initialLane: string;
  onClose: () => void;
}) {
  const { board } = props;
  const [composeFull, setComposeFull] = useState(false);
  const composeSheetRef = useSheetFocusTrap<HTMLElement>(props.open);
  const createCardMut = useCreateCard();
  const cardForm = useForm<CardValues>({
    resolver: zodResolver(cardSchema),
    defaultValues: { lane: "backlog" },
  });
  const { reset } = cardForm;
  useEffect(() => {
    if (props.open) reset({ title: "", desc: "", lane: props.initialLane });
  }, [props.open, props.initialLane, reset]);
  const showNewCard = props.open;
  const setShowNewCard = (next: boolean) => {
    if (!next) props.onClose();
  };

  return (
    <AnimatePresence>
      {showNewCard && (
        <div className="scrim" onClick={() => setShowNewCard(false)}>
          <motion.aside
            ref={composeSheetRef}
            role="dialog"
            aria-modal="true"
            aria-label="New card"
            tabIndex={-1}
            className={composeFull ? "detail full compose-sheet" : "detail compose-sheet"}
            initial={{ x: 56, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: 56, opacity: 0 }}
            transition={{ duration: 0.24, ease: "easeOut" }}
            onClick={(e) => e.stopPropagation()}
          >
            <form
              className="compose-form"
              onSubmit={cardForm.handleSubmit((values) =>
                createCardMut.mutate(
                  {
                    boardId: board.id,
                    title: values.title,
                    desc: values.desc,
                    lane: values.lane,
                  },
                  { onSuccess: () => props.onClose() },
                ),
              )}
            >
              <div className="detail-head">
                <span className="detail-lane">New card · {board.name}</span>
                <span className="detail-head-spacer" />
                <button
                  type="button"
                  className="menu-btn"
                  title={composeFull ? "Back to sheet" : "Expand full"}
                  aria-label={composeFull ? "Back to sheet" : "Expand full"}
                  onClick={() => setComposeFull(!composeFull)}
                >
                  {composeFull ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
                </button>
                <button
                  type="button"
                  className="close static"
                  aria-label="Close"
                  onClick={() => setShowNewCard(false)}
                >
                  <X size={16} />
                </button>
              </div>
              <div className="detail-body">
                <input
                  className="title-field"
                  aria-label="Card title"
                  placeholder="Card title"
                  autoFocus
                  {...cardForm.register("title")}
                />
                {cardForm.formState.errors.title && (
                  <div className="login-error">{cardForm.formState.errors.title.message}</div>
                )}
                <label className="lane-picker">
                  Lane
                  <span className="select-wrap">
                    <select {...cardForm.register("lane")}>
                      {board.lanes.map((lane) => (
                        <option key={lane.id} value={lane.id}>
                          {lane.name}
                        </option>
                      ))}
                    </select>
                    <ChevronDown size={15} className="select-chevron" />
                  </span>
                </label>
                <h3>Description</h3>
                <MarkdownField
                  value={cardForm.watch("desc") ?? ""}
                  onChange={(value) => cardForm.setValue("desc", value, { shouldDirty: true })}
                  rows={12}
                  placeholder="Describe the work… Markdown works here"
                />
              </div>
              <div className="compose-foot">
                <button type="button" className="ghost" onClick={() => setShowNewCard(false)}>
                  Cancel
                </button>
                <button type="submit" className="primary">
                  Add card
                </button>
              </div>
            </form>
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}
