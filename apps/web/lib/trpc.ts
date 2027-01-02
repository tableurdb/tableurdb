import { ceilingOf, UNATTENDED_HEADER } from "@tableurdb/core";
import { i18n } from "@lingui/core";
import {
  createTRPCClient,
  httpBatchLink,
  httpLink,
  routerType,
  splitLink,
} from "@trpc/client";
import { QueryClient } from "@tanstack/react-query";
import {
  createTRPCContext,
  createTRPCOptionsProxy,
} from "@trpc/tanstack-react-query";
import type { AppRouter } from "@tableurdb/api/router";
import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";
import { attendance } from "./attendance";
import { worthAsking } from "./errors";
import {
  bodyBytes,
  reserveKeepalive,
  releaseKeepalive,
} from "./keepalive-budget";
import { pagePerson } from "./page-person";
import { namesLink } from "./people";
import { proofLink } from "./proof";
import { hearRefusals } from "./reach";
import { tellingAnswers } from "./server-answers";
import { sessionOverLink } from "./session-over";
import { whileUnsent } from "./unsent-changes";

/**
 * The API serves this app on its own origin (ADR 0011): every call is a
 * relative URL, and the session cookie goes with it. Each call says the
 * language the app shows, so what the API names for the person (a new
 * table's grid, a copy) is in that language, and whether anyone was at the
 * page: a call it makes by itself keeps no session alive.
 */
const headers = () => ({
  ...(i18n.locale ? { "accept-language": i18n.locale } : {}),
  ...(attendance.isLeft() ? { [UNATTENDED_HEADER]: "1" } : {}),
});

/**
 * Reads the database may take seconds to compute. A batch answers when its
 * slowest call has: sent with the others, each of these would hold back a
 * whole page, and a dashboard would show none of its widgets before its
 * heaviest one. They go out one request each.
 */
const SLOW_READS: ReadonlySet<string> = new Set([
  "dashboards.widgetData",
  "rows.aggregate",
  "rows.find",
  "rows.place",
  "share.dashboardWidget",
]);

/**
 * For such a read (`queryOptions`): given up once nothing on the page shows
 * it any more, and the server stops working it out. A search typed letter
 * by letter leaves one behind at each stop.
 */
export const WHILE_SHOWN = { trpc: { abortOnUnmount: true } } as const;

/**
 * A change goes out at once, on its own. In the batch it waited for the
 * page's next task, behind the drawing of what it changed, and a page left
 * in between (an address typed, a tab closed) never sent it.
 */
export function goesAlone(call: { type: string; path: string }): boolean {
  return (
    call.type === "mutation" ||
    (call.type === "query" && SLOW_READS.has(call.path))
  );
}

/**
 * A call of a public link. The API takes so many of them a request and
 * refuses a request that names more (`request.link_calls`): a board reads
 * each of its stacks, so its calls go in batches of their own, none
 * larger than the server takes.
 */
export function isLinkCall(call: { path: string }): boolean {
  return call.path.startsWith("share.");
}

/** The longest address a read is asked by, its batch's included. */
const MAX_URL = 6_000;

/**
 * A read whose input is too long for an address: a filter of a hundred
 * conditions. Asked by its address it was never sent at all; it goes as a
 * request of its own, its input in the body.
 */
export function isLongRead(call: { type: string; input: unknown }): boolean {
  if (call.type !== "query" || call.input === undefined) return false;
  const input = JSON.stringify(call.input);
  // Room for the procedure's name and what a batch writes around its input.
  const room = MAX_URL - 500;
  // Most reads are short however each of their characters is written.
  return input.length * 9 > room && encodeURIComponent(input).length > room;
}

/**
 * A fetch that asks the browser to finish a change even when its page is
 * left before the answer: the person saw it saved. A change too large to
 * be kept so (a paste of many rows), or one that would leave no room for
 * a failure's report already in flight (`keepalive-budget.ts`), goes as
 * any request, and the page asks before it is left until it is answered.
 */
export function outlivingFetch(
  send: typeof fetch,
): (url: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  return async (url, init) => {
    const body = init?.body;
    const size =
      init?.method === "POST" && typeof body === "string"
        ? bodyBytes(body)
        : Number.POSITIVE_INFINITY;
    if (!reserveKeepalive(size)) {
      return init?.method === "POST"
        ? whileUnsent(() => send(url, init))
        : send(url, init);
    }
    try {
      return await send(url, { ...init, keepalive: true });
    } finally {
      releaseKeepalive(size);
    }
  };
}

/**
 * A fetch that tells the browser a read is what its page waits for. A
 * first page asks who asks, then for its routes' code (`first-page.ts`),
 * some twenty files, and a browser may hold a request back behind those
 * it ranks higher: Firefox ranks what a page asks by `fetch` under the
 * modules it preloads, and sent the read behind the code in half of the
 * first visits, though the page had asked for it first.
 */
export function awaitedFetch(
  send: typeof fetch,
): (url: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  return (url, init) => send(url, { ...init, priority: "high" });
}

/** Reads again who is signed in, where the page holds that someone is. */
function readSession(): void {
  const queryKey = reads.session.current.queryKey();
  if (!queryClient.getQueryData(queryKey)) return;
  // Calls refused together ask it once.
  void queryClient.invalidateQueries({ queryKey }, { cancelRefetch: false });
}

export function createClient() {
  const send = hearRefusals(
    tellingAnswers(pagePerson.asking((url, init) => window.fetch(url, init))),
  );
  return createTRPCClient({
    router: routerType<AppRouter>(),
    links: [
      proofLink(),
      namesLink(),
      sessionOverLink(readSession),
      splitLink({
        condition: isLongRead,
        true: httpLink({
          url: "/trpc",
          methodOverride: "POST",
          headers,
          fetch: awaitedFetch(send),
        }),
        false: splitLink({
          condition: goesAlone,
          true: httpLink({
            url: "/trpc",
            headers,
            fetch: outlivingFetch(send),
          }),
          false: splitLink({
            condition: isLinkCall,
            true: httpBatchLink({
              url: "/trpc",
              maxURLLength: MAX_URL,
              maxItems: ceilingOf("request.link_calls"),
              headers,
              fetch: awaitedFetch(send),
            }),
            // The API takes 100 calls a request at most (`maxBatchSize`).
            false: httpBatchLink({
              url: "/trpc",
              maxURLLength: MAX_URL,
              maxItems: 50,
              headers,
              fetch: awaitedFetch(send),
            }),
          }),
        }),
      }),
    ],
  });
}

/** The realtime socket, on the page's own host. */
export function socketUrl(): string {
  const scheme = window.location.protocol === "https:" ? "wss" : "ws";
  return `${scheme}://${window.location.host}/ws`;
}

/** Imperative client, for event handlers that do not need React Query. */
export const trpc = createClient();

export const { TRPCProvider, useTRPC } = createTRPCContext<AppRouter>();

/** The page's one cache of what it read. */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      refetchOnWindowFocus: false,
      retry: (failures, cause) => failures < 1 && worthAsking(cause),
    },
  },
});

/** What `useTRPC()` gives a component, for code that runs outside one. */
export const reads = createTRPCOptionsProxy<AppRouter>({
  client: trpc,
  queryClient,
});

export type RouterOutputs = inferRouterOutputs<AppRouter>;
export type RouterInputs = inferRouterInputs<AppRouter>;
