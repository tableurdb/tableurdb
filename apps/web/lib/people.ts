import type { TRPCLink } from "@trpc/client";
import type { AnyRouter } from "@trpc/server";
import { observable } from "@trpc/server/observable";
import { useSyncExternalStore } from "react";
import type { Collaborator } from "./types";

/**
 * The people a base's screens name, and those they offer. A row may name
 * someone who is not of the base: they left it, or answered one of its
 * forms. They are shown by their name and never offered, so the two are
 * asked for apart.
 */
export type People = {
  /** Who an account is: one of the base's people, or someone rows name. */
  get: (id: string) => Collaborator | undefined;
  /** The base's people: whom a list offers, a mention finds, a paste names. */
  members: readonly Collaborator[];
};

export const NO_PEOPLE: People = { get: () => undefined, members: [] };

export function peopleOf(
  members: readonly Collaborator[],
  named: ReadonlyMap<string, Collaborator> = new Map(),
): People {
  const byId = new Map(members.map((person) => [person.id, person]));
  return { get: (id) => byId.get(id) ?? named.get(id), members };
}

/**
 * Whom a list offers beside a value: the base's people, then those the
 * value holds who are not of the base any more, to be taken out of it.
 */
export function offered(
  people: People,
  held: readonly string[],
): readonly Collaborator[] {
  const members = new Set(people.members.map(({ id }) => id));
  const left = held.flatMap((id) =>
    members.has(id) ? [] : (people.get(id) ?? []),
  );
  return left.length === 0 ? people.members : [...people.members, ...left];
}

/** Whom the reads of this page named, whatever base they are of. */
const store = {
  named: new Map() as ReadonlyMap<string, Collaborator>,
  listeners: new Set<() => void>(),
};

function publish(named: ReadonlyMap<string, Collaborator>): void {
  store.named = named;
  for (const listener of store.listeners) listener();
}

function subscribe(listener: () => void): () => void {
  store.listeners.add(listener);
  return () => store.listeners.delete(listener);
}

/** Those the page's reads named. */
export const namedNow = () => store.named;

/** The same, followed as others are. */
export function useNamed(): ReadonlyMap<string, Collaborator> {
  return useSyncExternalStore(subscribe, namedNow);
}

/** What the page holds of others' names, gone with its session. */
export function forgetNames(): void {
  if (store.named.size > 0) publish(new Map());
}

function keepNames(people: readonly Collaborator[]): void {
  const fresh = people.filter(
    ({ id, displayName }) => store.named.get(id)?.displayName !== displayName,
  );
  if (fresh.length === 0) return;
  publish(
    new Map([
      ...store.named,
      ...fresh.map((person) => [person.id, person] as const),
    ]),
  );
}

/** Whom an answer says its rows name: `named`, beside the rows. */
function namedBy(answer: unknown): readonly Collaborator[] {
  return typeof answer === "object" && answer !== null && "named" in answer
    ? (answer.named as readonly Collaborator[])
    : [];
}

/**
 * Keeps whom each read names (`named`, `data/people-named.ts` of the
 * server): the grid, a calendar, a widget and a row's panel read rows each
 * their own way, and none has a word to say about it.
 */
export function namesLink<Router extends AnyRouter>(): TRPCLink<Router> {
  return () =>
    ({ op, next }) =>
      observable((observer) =>
        next(op).subscribe({
          next: (value) => {
            if ("data" in value.result) keepNames(namedBy(value.result.data));
            observer.next(value);
          },
          error: (error) => observer.error(error),
          complete: () => observer.complete(),
        }),
      );
}
