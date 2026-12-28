/**
 * A page its reader has the browser translate.
 *
 * The browser takes each text out of the page and puts elements in its place
 * that hold the translated words. The app still holds the text it drew: it
 * writes the next value into it, where nobody sees it, and the day it takes
 * it out, or puts something before it, the page has no such child. That is an
 * error in the middle of a drawing, and the whole page goes with it: a form
 * half filled in by someone who reads none of the product's languages.
 *
 * Here each text taken out is remembered with what stands in for it, and is
 * back in its place before the app touches it. The browser translates it
 * again, as it does anything new on the page.
 */

/** What a browser wraps the translated words in: Chrome, Edge and others. */
const STAND_IN = "FONT";

/** How the app puts a part of the page in another, or takes it out. */
type Drawn = (this: Node, child: Node, before?: Node | null) => Node;

/** The parts of a page this follows, as the browser gives them. */
type Place = { readonly nodeName: string; readonly isConnected: boolean };

/**
 * The element put in place of a text that `change` took out, if one was: in
 * the same step, or just before or after the text it then took out.
 */
export function standInOf<Found extends Place>(change: {
  addedNodes: Iterable<Found>;
  previousSibling: Found | null;
  nextSibling: Found | null;
}): Found | undefined {
  return [
    ...change.addedNodes,
    change.previousSibling,
    change.nextSibling,
  ].find(
    (node): node is Found =>
      node !== null && node.nodeName === STAND_IN && node.isConnected,
  );
}

/** Keeps the app drawing in `page` while the browser translates it. */
export function followTranslation(page: Window & typeof globalThis): void {
  const standIns = new WeakMap<Node, Node>();
  const { prototype } = page.Node;
  const own = (name: "appendChild" | "insertBefore" | "removeChild") =>
    Reflect.get(prototype, name) as Drawn;
  const append = own("appendChild");
  const insert = own("insertBefore");
  const remove = own("removeChild");
  /** Puts a text back where the browser took it out. */
  const putBack = (node: Node) => {
    const standIn = standIns.get(node);
    standIns.delete(node);
    if (standIn && !node.parentNode) {
      standIn.parentNode?.replaceChild(node, standIn);
    }
  };
  /** A text that is nowhere: taken out, and nothing seen in its place. */
  const isLost = (node: Node) =>
    node.nodeType === page.Node.TEXT_NODE && !node.parentNode;

  // A text taken out is followed from there, for what the app writes in it. An
  // observer of the whole page's texts also tells what was written in it before
  // this was called, a drawing or two after the browser took it out.
  const observer = new page.MutationObserver((changes) => {
    for (const change of changes) {
      if (change.type === "characterData") {
        putBack(change.target);
        continue;
      }
      for (const node of change.removedNodes) {
        if (!isLost(node)) continue;
        const standIn = standInOf(change);
        if (!standIn) continue;
        standIns.set(node, standIn);
        observer.observe(node, { characterData: true });
      }
    }
  });
  observer.observe(page.document, {
    childList: true,
    characterData: true,
    subtree: true,
  });

  Object.assign(prototype, {
    appendChild(child) {
      putBack(child);
      return append.call(this, child);
    },
    insertBefore(child, before = null) {
      putBack(child);
      if (before) putBack(before);
      return insert.call(this, child, before && isLost(before) ? null : before);
    },
    removeChild(child) {
      putBack(child);
      return isLost(child) ? child : remove.call(this, child);
    },
  } satisfies Record<string, Drawn>);
}
