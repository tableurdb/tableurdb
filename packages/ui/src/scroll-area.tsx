import {
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { cn } from "./cn";
import { needsTabStop } from "./scroll-stop";

/**
 * Whether what scrolls must take Tab itself (`needsTabStop`), followed as it
 * and what it holds change size.
 */
export function useTabStop(
  scroller: RefObject<HTMLElement | null>,
  content: RefObject<HTMLElement | null>,
): boolean {
  const [tabStop, setTabStop] = useState(false);
  useEffect(() => {
    const area = scroller.current;
    const held = content.current;
    if (!area || !held) return;
    const observer = new ResizeObserver(() => {
      setTabStop(needsTabStop(area));
    });
    observer.observe(area);
    observer.observe(held);
    return () => observer.disconnect();
  }, [scroller, content]);
  return tabStop;
}

/** What scrolls where it has not the room it asks for, from the keyboard too. */
export function ScrollArea(props: {
  /** Its name, for whoever reaches it with Tab. */
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const tabStop = useTabStop(scroller, content);
  return (
    <div
      ref={scroller}
      className={cn(
        "overflow-y-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
        props.className,
      )}
      {...(tabStop
        ? { tabIndex: 0, role: "group", "aria-label": props.label }
        : {})}
    >
      <div ref={content}>{props.children}</div>
    </div>
  );
}
