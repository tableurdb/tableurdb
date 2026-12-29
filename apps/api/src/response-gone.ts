/** What says, of a response, that its client is no longer there. */
export type Leaving = {
  destroyed?: boolean;
  /** Over HTTP/2, the request's own stream: the response says nothing. */
  stream?: { destroyed: boolean };
};

/** Whether nobody waits for a response any more. One made in-process says no. */
export function responseGone(response: Leaving): boolean {
  return response.destroyed ?? response.stream?.destroyed ?? false;
}

/**
 * Runs `act` once a response has gone, sent whole or left by its client: at
 * once when it has already. Its `close` is said a single time, and a client
 * may leave while its request waits for its turn or for the database: whoever
 * listens after that is never told.
 */
export function onceGone(
  response: Leaving & {
    once: (event: "close", listener: () => void) => unknown;
  },
  act: () => void,
): void {
  if (responseGone(response)) act();
  else response.once("close", act);
}
