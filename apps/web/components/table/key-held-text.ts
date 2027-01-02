/**
 * A client's table that took another primary key, or lost the one it had,
 * while TableurDB keeps things for its rows under that one (ADR 0314): it is
 * read and not written until they are found under the new one. Why, and what
 * to do, in one sentence wherever it is said.
 */
import { useLingui } from "@lingui/react/macro";
import type { CatalogTable } from "../../lib/types";

export type KeyHeld = NonNullable<
  NonNullable<CatalogTable["external"]>["keyHeld"]
>;

/** What a table held without a key says of itself. */
export function useKeyHeldText(): (held: KeyHeld) => string {
  const { t } = useLingui();
  return ({ why, former }) => {
    const key = former.join(", ");
    switch (why) {
      case "none":
        return t`Read-only: this table has no primary key any more, and what TableurDB keeps for its rows goes by ${{ key }}. Give it a primary key again in its database, then refresh its fields.`;
      case "waiting":
        return t`Read-only: this table has another primary key than ${{ key }}, and what TableurDB keeps for its rows has yet to follow it. Refresh its fields.`;
      case "gone":
        return t`Read-only: this table has another primary key, and what TableurDB keeps for its rows goes by ${{ key }}, which it no longer has. Put that column back with its values in its database, then refresh its fields.`;
      case "twice":
        return t`Read-only: this table has another primary key, and what TableurDB keeps for its rows goes by ${{ key }}, which several rows now share. Make it different on each row again in its database, then refresh its fields.`;
      case "type":
        return t`Read-only: this table has another primary key, and what TableurDB keeps for its rows goes by ${{ key }}, whose type changed: some rows are no longer found by it. Give it its former type back in its database, then refresh its fields.`;
      case "unknown":
        return t`Read-only: this table has another primary key, and nothing says any more which one TableurDB kept things for its rows by. To write in it again, delete it here, where its rows stay in its database, and expose it again: what was kept for them is lost.`;
      case "side":
        return t`Read-only: this table has another primary key than ${{ key }}, and the source's account could not make the table that keeps the fields TableurDB adds again for it. Let the account create tables in the source's side schema, then refresh its fields.`;
    }
  };
}
