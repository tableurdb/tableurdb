import { cn } from "@tableurdb/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { FigureTarget } from "./figure-address";

const TABLE = "/b/$baseId/t/$tableId/{-$viewId}";

function rowsAddress({ baseId, tableId, behind }: FigureTarget) {
  return {
    to: TABLE,
    params: { baseId, tableId },
    search: { behind },
  } as const;
}

/** A figure that opens the rows it is worked out from, or that figure alone. */
export function RowsLink({
  target,
  label,
  className,
  children,
}: {
  target: FigureTarget | undefined;
  /** What it says beyond its text, where nothing around it does. */
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  if (!target) return children;
  return (
    <Link
      {...rowsAddress(target)}
      aria-label={label}
      className={cn(
        "rounded-xs underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring",
        className,
      )}
    >
      {children}
    </Link>
  );
}

/** Opens them from a drawing, whose marks are no links. */
export function useOpenRows(): (target: FigureTarget) => void {
  const navigate = useNavigate();
  return (target) => void navigate(rowsAddress(target));
}
