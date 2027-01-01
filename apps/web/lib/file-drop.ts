/**
 * Files dragged over the page from outside it: the places that take them,
 * and what becomes of those let go anywhere else.
 */
import { type DragEvent, useState } from "react";

/** Whether what is dragged is files, and not a row or a word of the page. */
const carriesFiles = (data: Pick<DataTransfer, "types"> | null): boolean =>
  data?.types.includes("Files") === true;

/** What a drag that began in a page of ours carries, beside the rest. */
const OF_THE_PAGE = "application/x-tableurdb-page";

/**
 * Whether what is dragged is files from outside. A browser carries a picture of
 * the page as a file too: it would write the small picture a cell draws in
 * place of the file it stands for.
 */
export const fromOutside = (data: Pick<DataTransfer, "types">): boolean =>
  carriesFiles(data) && !data.types.includes(OF_THE_PAGE);

/**
 * A place that takes the files let go on it: what its element is given, and
 * whether some are held over it. What it lies in hears nothing of them: a row
 * of the grid, which takes rows only, would say no for its cells.
 */
export function useFileDrop(onFiles: ((files: File[]) => void) | undefined) {
  const [over, setOver] = useState(false);
  const hear =
    (then: (event: DragEvent<HTMLElement>) => void) =>
    (event: DragEvent<HTMLElement>) => {
      if (!onFiles || !fromOutside(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      then(event);
    };
  const held = (event: DragEvent<HTMLElement>) => {
    event.dataTransfer.dropEffect = "copy";
    setOver(true);
  };
  return {
    over,
    dropProps: {
      onDragEnter: hear(held),
      onDragOver: hear(held),
      onDragLeave: hear((event) => {
        const to = event.relatedTarget;
        if (!(to instanceof Node && event.currentTarget.contains(to)))
          setOver(false);
      }),
      onDrop: hear((event) => {
        setOver(false);
        const files = [...event.dataTransfer.files];
        if (files.length > 0) onFiles?.(files);
      }),
    },
  };
}

/**
 * A file let go where nothing takes it is opened by the browser in place of
 * the page, and what was being typed goes with it. There the page says no to
 * it. A control that takes a file by itself keeps its own way, and so does a
 * text being edited, which answers for what is dropped in it. What the page
 * draws is marked as its own (`fromOutside`).
 */
export function refuseStrayFiles(page: Pick<Window, "addEventListener">): void {
  page.addEventListener("dragstart", ({ dataTransfer }) => {
    if (carriesFiles(dataTransfer)) dataTransfer?.setData(OF_THE_PAGE, "1");
  });
  page.addEventListener("dragover", (event) => {
    if (!isStray(event) || at(event)?.isContentEditable) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
  });
  page.addEventListener("drop", (event) => {
    if (isStray(event)) event.preventDefault();
  });
}

const at = (event: globalThis.DragEvent) =>
  event.target as Partial<HTMLInputElement> | null;

/** Whether files are over a place that has said nothing of them. */
function isStray(event: globalThis.DragEvent): boolean {
  return (
    !event.defaultPrevented &&
    carriesFiles(event.dataTransfer) &&
    !(at(event)?.tagName === "INPUT" && at(event)?.type === "file")
  );
}
