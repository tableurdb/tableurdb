import { cn } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { type ComponentProps, type ReactNode, useRef } from "react";
import { useRowDrop } from "../../lib/drag";
import { LANE_HEAD, LaneFrame, LaneName } from "./kanban-parts";
import { DROP_FOCUS } from "./kanban-stack";
import type { KanbanStack } from "./kanban-stacks";

/**
 * The name of a lane and its count, which stay at the top while its stacks go
 * under them, and fold them. A card dropped on it joins the lane in the stack
 * it is in. Out of reach it is no place to drop: the keyboard, which goes
 * through these in the order they come to be, finds it before its stacks.
 */
function LaneHead({
  lane,
  name,
  count,
  folded,
  reachable,
  menu,
  onToggle,
  onDrop,
}: {
  lane: KanbanStack;
  name: string;
  count: number;
  folded: boolean;
  reachable: boolean;
  menu: ReactNode;
  onToggle: () => void;
  onDrop: (rowId: string, seen: string | undefined) => void;
}) {
  const { t } = useLingui();
  const head = useRef<HTMLDivElement>(null);
  const { dropProps, isDropTarget } = useRowDrop(
    head,
    (rowId, _from, { seen }) => onDrop(rowId, seen),
    { enabled: reachable },
  );
  return (
    <div
      {...dropProps}
      ref={head}
      role="group"
      aria-label={t`Lane ${{ name: name }}`}
      tabIndex={-1}
      data-lane-name={lane.id}
      className={cn(
        LANE_HEAD,
        DROP_FOCUS,
        isDropTarget && "outline-2 outline-primary",
      )}
    >
      <LaneName
        name={name}
        color={lane.color}
        count={count}
        folded={folded}
        onToggle={onToggle}
      >
        {menu}
      </LaneName>
    </div>
  );
}

/** A lane of a board whose cards are carried: see `LaneFrame`. */
export function KanbanLane({
  lane,
  count,
  folded,
  menu,
  onToggle,
  onDrop,
  ...frame
}: Omit<ComponentProps<typeof LaneFrame>, "id" | "name" | "head"> & {
  lane: KanbanStack;
  /** Its rows, as the database counts them. */
  count: number;
  /** What else is done with the lane, beside what folds it. */
  menu: ReactNode;
  onToggle: () => void;
  /** A card dropped on its name; `seen` is as in `DroppedAt`. */
  onDrop: (rowId: string, seen: string | undefined) => void;
}) {
  const { t } = useLingui();
  const name = lane.label || t`No value`;
  return (
    <LaneFrame
      {...frame}
      id={lane.id}
      name={name}
      folded={folded}
      head={(drawn) => (
        <LaneHead
          lane={lane}
          name={name}
          count={count}
          folded={folded}
          reachable={drawn}
          menu={menu}
          onToggle={onToggle}
          onDrop={onDrop}
        />
      )}
    />
  );
}
