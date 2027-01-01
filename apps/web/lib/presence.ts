import type { ServerMessage } from "./realtime-connection";

/** Where one tab of someone else is on a table. */
export type Presence = {
  userId: string;
  name: string;
  viewId?: string;
  rowId?: string;
  column?: string;
  seen: number;
};

/** The tabs open on a table, each by the name the server gave it. */
export type Peers = ReadonlyMap<string, Presence>;

/** A tab that said nothing this long is gone: it says where it is every 15 s. */
const SILENT_MS = 40_000;

/** The tabs open once one said where it is, or that it left. */
export function peersAfter(
  peers: Peers,
  message: Extract<ServerMessage, { type: "presence" }>,
  now: number,
): Peers {
  const next = new Map(peers);
  if (message.gone) {
    next.delete(message.tab);
  } else {
    next.set(message.tab, {
      userId: message.userId,
      name: message.name,
      viewId: message.viewId,
      rowId: message.rowId,
      column: message.column,
      seen: now,
    });
  }
  return next;
}

/** Without the tabs that went silent; the same map when none did. */
export function peersStill(peers: Peers, now: number): Peers {
  const next = new Map(
    [...peers].filter(([, peer]) => now - peer.seen < SILENT_MS),
  );
  return next.size === peers.size ? peers : next;
}

/** The most people a table's header names one by one. */
const MOST_NAMED = 6;

/**
 * The people of these tabs, each once, in the order they came: those named
 * one by one, and the others, who are counted.
 */
export function peopleOf(presence: readonly Presence[]): {
  named: Presence[];
  others: Presence[];
} {
  const people = [
    ...new Map(presence.map((peer) => [peer.userId, peer] as const)).values(),
  ];
  return {
    named: people.slice(0, MOST_NAMED),
    others: people.slice(MOST_NAMED),
  };
}
