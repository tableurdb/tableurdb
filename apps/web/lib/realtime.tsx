import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  Connection,
  type ServerMessage,
  type Subscriber,
} from "./realtime-connection";
import { passes } from "./errors";
import { retryFailedReads } from "./failed-reads";
import { oncePerBurst } from "./once-per-burst";
import { peersAfter, peersStill, type Peers, type Presence } from "./presence";
import { serverAnswers } from "./server-answers";
import { socketUrl } from "./trpc";
const ConnectionContext = createContext<Connection | null>(null);

/**
 * The page's realtime connection (ADR 0049), opened while `enabled`. It
 * reconnects at once when the network comes back or the tab is shown.
 */
export function RealtimeProvider({
  children,
  enabled,
}: {
  children: ReactNode;
  enabled: boolean;
}) {
  const queryClient = useQueryClient();
  // The server closed the link: the session ended elsewhere, or what this
  // person may read has changed (a role taken away). Everything on the
  // screen is read again: the session sends the page to sign-in, and the
  // catalog says of a base that is no longer theirs that it is not, where
  // its rows stayed on the screen with nothing said.
  const onUnauthorized = useEffectEvent(() => {
    void queryClient.invalidateQueries();
  });
  // What failed to be read while the server was away is read now, where
  // each page waited for its "Try again". What the server refused stays so.
  const onBack = useEffectEvent(() => {
    void retryFailedReads(queryClient, passes);
  });
  const [connection] = useState(
    () =>
      new Connection({
        url: socketUrl,
        open: (url) => new WebSocket(url),
      }),
  );
  useEffect(() => {
    if (!enabled) return;
    const offUnauthorized = connection.onUnauthorized(() => {
      onUnauthorized();
    });
    const offBack = connection.onBack(() => {
      onBack();
    });
    const offAnswers = serverAnswers.listen(() => {
      connection.answered();
    });
    connection.start();
    const wake = () => {
      connection.wake();
    };
    const shown = () => {
      if (document.visibilityState === "visible") wake();
    };
    window.addEventListener("online", wake);
    document.addEventListener("visibilitychange", shown);
    return () => {
      window.removeEventListener("online", wake);
      document.removeEventListener("visibilitychange", shown);
      offUnauthorized();
      offBack();
      offAnswers();
      connection.stop();
    };
  }, [connection, enabled]);
  return (
    <ConnectionContext.Provider value={connection}>
      {children}
    </ConnectionContext.Provider>
  );
}

/**
 * Follows a channel (table, base, or account id) while mounted. `resync`
 * says how to re-read everything shown from it: realtime messages are
 * hints, and some may be lost (ADR 0049).
 */
export function useChannel(
  channel: string | undefined,
  handlers: Subscriber,
): void {
  const connection = useContext(ConnectionContext);
  // The latest handlers, without subscribing again each time they change.
  const onMessage = useEffectEvent((message: ServerMessage) => {
    handlers.message(message);
  });
  const onResync = useEffectEvent(() => {
    handlers.resync();
  });
  const onFollowed = useEffectEvent(() => {
    handlers.followed?.();
  });
  useEffect(() => {
    if (!connection || !channel) return;
    return connection.subscribe(channel, {
      message: (message) => {
        onMessage(message);
      },
      resync: () => {
        onResync();
      },
      followed: () => {
        onFollowed();
      },
    });
  }, [connection, channel]);
}

/**
 * Calls `read` once per burst of the messages `heard` keeps, `delay` after
 * the first, and waits for the read that follows a change before the next.
 * It is called too when the link comes back: messages may have been lost
 * meanwhile. `heard` is the module's own, never made while drawing.
 */
function useChanges(
  channel: string | undefined,
  heard: (message: ServerMessage) => boolean,
  delay: number,
  read: () => unknown,
): void {
  const connection = useContext(ConnectionContext);
  // The latest callback, without subscribing again each time it changes.
  const changed = useEffectEvent(() => read());
  useEffect(() => {
    if (!connection || !channel) return;
    const burst = oncePerBurst(() => changed(), delay);
    const leave = connection.subscribe(channel, {
      message: (message) => {
        if (heard(message)) burst.soon();
      },
      resync: () => {
        burst.soon();
      },
    });
    return () => {
      leave();
      burst.cancel();
    };
  }, [connection, channel, heard, delay]);
}

const rowsMoved = ({ type }: ServerMessage) => type === "rows";
const catalogMoved = ({ type }: ServerMessage) => type === "catalog";
const commentsMoved = ({ type }: ServerMessage) => type === "comments";

/** How long after a table's first change a figure of it is read again. */
const TABLE_CHANGES_DELAY_MS = 2000;

/**
 * Tells when the rows of a table changed: for what shows a figure of the
 * table rather than its rows, and reads the whole of it again (a
 * dashboard's widgets). A grid follows row by row (`useRows`).
 */
export const useTableChanges = (
  tableId: string | undefined,
  read: () => unknown,
): void => useChanges(tableId, rowsMoved, TABLE_CHANGES_DELAY_MS, read);

/** How long after a change of a base's fields what follows them reads. */
const CATALOG_CHANGES_DELAY_MS = 500;

/**
 * Tells when a base's tables or fields changed: a program that adds thirty
 * fields in a few seconds makes each open page read once or twice, not
 * thirty times side by side.
 */
export const useCatalogChanges = (
  baseId: string | undefined,
  read: () => unknown,
): void => useChanges(baseId, catalogMoved, CATALOG_CHANGES_DELAY_MS, read);

/** Short: someone may be waiting for an answer with the row open. */
const COMMENTS_CHANGES_DELAY_MS = 300;

/** Tells when someone wrote, changed, resolved or deleted a table's comment. */
export const useCommentChanges = (
  tableId: string | undefined,
  read: () => unknown,
): void => useChanges(tableId, commentsMoved, COMMENTS_CHANGES_DELAY_MS, read);

function useSocketSend(): (message: Record<string, unknown>) => void {
  const connection = useContext(ConnectionContext);
  return useMemo(() => (message) => connection?.send(message), [connection]);
}

const noDownChange = () => () => undefined;

/** True once the page has had no realtime link for a while. */
export function useConnectionDown(): boolean {
  const connection = useContext(ConnectionContext);
  return useSyncExternalStore(
    connection ? (listener) => connection.onDownChange(listener) : noDownChange,
    () => connection?.isDown() ?? false,
  );
}

/** Opens a link now, without waiting for the next try. */
export function useReconnect(): () => void {
  const connection = useContext(ConnectionContext);
  return useCallback(() => {
    connection?.reconnect();
  }, [connection]);
}

/** Tabs that come together are answered together. */
const MEETING_DELAY_MS = 200;

/** Who else is on a table, tab by tab, refreshed by a heartbeat. */
export function usePresence(
  channel: string | undefined,
  selfId: string | undefined,
  mine: { viewId?: string; rowId?: string; column?: string },
): Presence[] {
  const send = useSocketSend();
  const [peers, setPeers] = useState<Peers>(new Map());
  const { viewId, rowId, column } = mine;
  const tell = useCallback(() => {
    if (channel) send({ type: "presence", channel, viewId, rowId, column });
  }, [channel, viewId, rowId, column, send]);
  const meeting = useRef<ReturnType<typeof oncePerBurst>>(undefined);
  const answer = useEffectEvent(() => tell());
  useEffect(() => {
    const burst = oncePerBurst(() => answer(), MEETING_DELAY_MS);
    meeting.current = burst;
    return () => burst.cancel();
  }, []);
  useChannel(channel, {
    message: (message) => {
      if (message.type !== "presence" || message.userId === selfId) return;
      // It did not hear what this page said before it came: told now, it
      // shows who is here at once rather than in 15 s.
      if (!message.gone && !peers.has(message.tab)) meeting.current?.soon();
      const now = Date.now();
      setPeers((current) => peersAfter(current, message, now));
    },
    resync: () => undefined,
    // A page just opened, or back after a gap: what it said before was not
    // heard, and is said now rather than in 15 s.
    followed: tell,
  });
  useEffect(() => {
    tell();
    const timer = setInterval(tell, 15_000);
    return () => clearInterval(timer);
  }, [tell]);
  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      setPeers((current) => peersStill(current, now));
    }, 10_000);
    return () => clearInterval(timer);
  }, []);
  return [...peers.values()];
}
