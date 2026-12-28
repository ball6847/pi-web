import { useDroppable } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { MoreHorizontal } from "lucide-react";
import type { Board, Card, Lane } from "../../types";

interface ColumnProps {
  board: Board;
  lane: Lane;
  cards: Card[];
  overId: string | null;
  children: React.ReactNode;
  quickAdd: React.ReactNode;
  onMoveLane: (lane: Lane, dir: -1 | 1) => void;
  onConfigure: () => void;
  onDeleteLane: (lane: Lane) => void;
}

export function LaneColumn(props: ColumnProps) {
  const { lane, cards } = props;
  const { setNodeRef, isOver } = useDroppable({ id: `lane:${lane.id}` });
  return (
    <div ref={setNodeRef} className={isOver || props.overId === lane.id ? "column over" : "column"}>
      <div className="column-head">
        <span className="lane-dot" style={{ background: lane.color }} />
        {lane.name}
        <span className="column-count">{cards.length}</span>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button className="menu-btn" aria-label="Lane menu">
              <MoreHorizontal size={15} />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="card-menu radix" sideOffset={6} align="end">
              <DropdownMenu.Item className="menu-item" onSelect={() => props.onMoveLane(lane, -1)}>
                Move lane left
              </DropdownMenu.Item>
              <DropdownMenu.Item className="menu-item" onSelect={() => props.onMoveLane(lane, 1)}>
                Move lane right
              </DropdownMenu.Item>
              <DropdownMenu.Item className="menu-item" onSelect={props.onConfigure}>
                Rename / instructions…
              </DropdownMenu.Item>
              {lane.id !== "backlog" && (
                <DropdownMenu.Item
                  className="menu-item menu-danger"
                  onSelect={() => props.onDeleteLane(lane)}
                >
                  Delete lane (cards to Backlog)
                </DropdownMenu.Item>
              )}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
      <SortableContext items={cards.map((c) => c.id)} strategy={verticalListSortingStrategy}>
        {props.children}
      </SortableContext>
      {cards.length === 0 && <div className="column-empty">No cards</div>}
      {props.quickAdd}
    </div>
  );
}
