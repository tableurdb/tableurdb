import { type RefObject, useEffectEvent, useLayoutEffect, useRef } from "react";

/** A block of a scroller: where its top is in what scrolls, and its height. */
export type Block<Key> = { key: Key; top: number; height: number };

/**
 * Where a scroller goes for what it shows to stay in its place once its
 * blocks have changed: the first in sight that is still there does not move
 * (`heldTop`). A view at its very top stays there.
 */
export function steadyTop<Key>(
  before: readonly Block<Key>[],
  after: readonly Block<Key>[],
  from: number,
): number {
  if (from <= 0) return from;
  const now = new Map(after.map((block) => [block.key, block]));
  for (const { key, top, height } of before) {
    const there = now.get(key);
    // A place is rounded to the screen's own pixels, a height is not.
    if (!there || top + height < from + 1) continue;
    return heldTop(there, top - from);
  }
  return from;
}

/**
 * Where a scroller goes for a block to be at an offset from the top of the
 * view. One that would then be out of sight, folded since, is shown from its
 * top.
 */
export function heldTop(
  { top, height }: Pick<Block<unknown>, "top" | "height">,
  offset: number,
): number {
  return offset < 1 - height ? top : top - offset;
}

/** What keeps the blocks of a scroller in their place. */
type Steady = {
  look: () => void;
  hold: (block: Element, offset?: number) => void;
  stop: () => void;
};

function steadyView(
  node: HTMLElement,
  selector: string,
  scroll: (move: () => void) => void,
): Steady {
  let blocks: Block<Element>[] = [];
  let top = node.scrollTop;
  /** The block gone to, and where in the view: until one goes on from there. */
  let held: { block: Element; offset: number } | undefined;
  const watcher = new ResizeObserver(() => look());
  const watched = new Set<Element>();

  function measured(): Block<Element>[] {
    const start =
      node.getBoundingClientRect().top + node.clientTop - node.scrollTop;
    return [...node.querySelectorAll(selector)].map((key) => {
      const box = key.getBoundingClientRect();
      return { key, top: box.top - start, height: box.height };
    });
  }
  function watch(): void {
    const drawn = new Set(blocks.map(({ key }) => key));
    for (const block of drawn) {
      if (watched.has(block)) continue;
      watched.add(block);
      watcher.observe(block);
    }
    for (const block of watched) {
      if (drawn.has(block)) continue;
      watched.delete(block);
      watcher.unobserve(block);
    }
  }
  function goTo(to: number): void {
    scroll(() => {
      if (Math.abs(to - node.scrollTop) >= 1) node.scrollTop = to;
    });
    top = node.scrollTop;
  }
  function look(): void {
    const now = measured();
    const end = node.scrollHeight - node.clientHeight;
    // Shorter than where it was, it has gone up to its end by itself.
    const from =
      top > end + 1 && node.scrollTop > end - 1 ? top : node.scrollTop;
    if (Math.abs(from - top) > 1) held = undefined;
    const aim = now.find(({ key }) => key === held?.block);
    goTo(
      aim && held ? heldTop(aim, held.offset) : steadyTop(blocks, now, from),
    );
    blocks = now;
    watch();
  }
  function hold(block: Element, offset?: number): void {
    blocks = measured();
    top = node.scrollTop;
    const aim = blocks.find(({ key }) => key === block);
    if (!aim) return;
    held = { block, offset: offset ?? aim.top - top };
    goTo(heldTop(aim, held.offset));
    watch();
  }
  const letGo = () => {
    held = undefined;
  };
  const passive = { passive: true };
  node.addEventListener("scroll", look, passive);
  node.addEventListener("pointerdown", letGo, passive);
  node.addEventListener("keydown", letGo, passive);
  return {
    look,
    hold,
    stop: () => {
      watcher.disconnect();
      node.removeEventListener("scroll", look);
      node.removeEventListener("pointerdown", letGo);
      node.removeEventListener("keydown", letGo);
    },
  };
}

/**
 * Keeps what a scroller shows in its place while its blocks, one under the
 * other, come, go and take another height: drawn as they come near, each is
 * then as tall as what it holds. Not every browser does so by itself, and
 * none for a block drawn anew, so that the scroller asks them not to
 * (`overflow-anchor: none`). What is returned holds a block gone to at an
 * offset from the top of the view, where it is unless one is said.
 */
export function useSteadyScroll(
  scroller: RefObject<HTMLElement | null>,
  /** What finds the blocks. */
  selector: string,
  /** Moves the scroller for them: given what does. */
  onScroll: (move: () => void) => void,
): (block: Element | null | undefined, offset?: number) => void {
  const view = useRef<Steady>(undefined);
  const scroll = useEffectEvent(onScroll);
  useLayoutEffect(() => {
    if (!scroller.current) return;
    const own = steadyView(scroller.current, selector, (move) => scroll(move));
    view.current = own;
    return own.stop;
  }, [scroller, selector]);
  // The blocks come and go with what is drawn.
  useLayoutEffect(() => view.current?.look());
  return (block, offset) => {
    if (block) view.current?.hold(block, offset);
  };
}
