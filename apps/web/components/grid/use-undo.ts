import { useState } from "react";
import { UndoStack, type UndoSizes } from "../../lib/undo-stack";
/** Client-side undo stack for this session (`UndoStack`). */
export function useUndo(
  options: ConstructorParameters<typeof UndoStack>[1] = {},
) {
  // What rendering needs from the stack, kept in state so a change shows.
  const [sizes, setSizes] = useState<UndoSizes>({ past: 0, future: 0 });
  const [stack] = useState(() => new UndoStack(setSizes, options));
  return {
    push: stack.push,
    gesture: stack.gesture,
    undo: stack.undo,
    undoStep: stack.undoStep,
    redo: stack.redo,
    canUndo: sizes.past > 0,
    canRedo: sizes.future > 0,
  };
}
