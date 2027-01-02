import { describe, expect, it } from "vitest";
import { peersAfter, peersStill, peopleOf, type Peers } from "./presence";

const said = (tab: string, more: { userId?: string; gone?: boolean } = {}) => ({
  type: "presence" as const,
  channel: "table",
  tab,
  userId: "u1",
  name: "Ada",
  rowId: "r1",
  column: "title",
  ...more,
});

describe("who else is on a table", () => {
  it("keeps a person while one of their tabs is open", () => {
    const none: Peers = new Map();
    const both = peersAfter(
      peersAfter(none, said("t1"), 0),
      { ...said("t2"), rowId: "r2" },
      0,
    );
    expect([...both.values()].map((peer) => peer.rowId)).toEqual(["r1", "r2"]);
    const one = peersAfter(both, said("t1", { gone: true }), 1);
    expect([...one.keys()]).toEqual(["t2"]);
    expect(peersAfter(one, said("t2", { gone: true }), 2).size).toBe(0);
  });

  it("lets a silent tab go, and redraws nothing when none is", () => {
    const peers = peersAfter(
      peersAfter(new Map(), said("t1"), 0),
      said("t2"),
      30_000,
    );
    expect(peersStill(peers, 39_999)).toBe(peers);
    expect([...peersStill(peers, 40_000).keys()]).toEqual(["t2"]);
  });

  it("names each person once, whatever their tabs", () => {
    const peers = [said("t1"), said("t2"), said("t3", { userId: "u2" })].reduce(
      (open: Peers, message) => peersAfter(open, message, 0),
      new Map(),
    );
    const { named, others } = peopleOf([...peers.values()]);
    expect(named.map((peer) => peer.userId)).toEqual(["u1", "u2"]);
    expect(others).toEqual([]);
  });

  it("leaves none out: those past the sixth are the others", () => {
    const people = [1, 2, 3, 4, 5, 6, 7, 8, 8].map((n) => ({
      userId: `u${n}`,
      name: `Person ${n}`,
      seen: 0,
    }));
    const { named, others } = peopleOf(people);
    expect(named.map((peer) => peer.userId)).toEqual([
      "u1",
      "u2",
      "u3",
      "u4",
      "u5",
      "u6",
    ]);
    expect(others.map((peer) => peer.userId)).toEqual(["u7", "u8"]);
  });
});
