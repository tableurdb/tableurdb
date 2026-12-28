import { describe, expect, it } from "vitest";
import { HostList } from "./host-list.js";

const SETTING = "TABLEURDB_SOURCES_ALLOWED_HOSTS";

describe("the hosts a setting names", () => {
  it("holds listed names, domains, addresses, and ranges only", () => {
    const list = new HostList(
      SETTING,
      " db.internal, *.corp.example ,10.0.0.0/8,192.168.1.20, fd00::/8",
    );
    expect(list.holds("db.internal")).toBe(true);
    expect(list.holds("DB.Internal")).toBe(true);
    expect(list.holds("erp.corp.example")).toBe(true);
    expect(list.holds("corp.example")).toBe(false);
    expect(list.holds("evilcorp.example")).toBe(false);
    expect(list.holds("10.20.30.40")).toBe(true);
    expect(list.holds("11.0.0.1")).toBe(false);
    expect(list.holds("192.168.1.20")).toBe(true);
    expect(list.holds("fd12::1")).toBe(true);
    expect(list.holds("db.internal.attacker.example")).toBe(false);
  });

  it("holds none when empty, and refuses a malformed entry", () => {
    expect(new HostList(SETTING, "").holds("localhost")).toBe(false);
    expect(new HostList(SETTING, undefined).entries).toEqual([]);
    expect(() => new HostList(SETTING, "*")).toThrow(
      "TABLEURDB_SOURCES_ALLOWED_HOSTS: invalid entry *",
    );
    expect(() => new HostList(SETTING, "10.0.0.0/40")).toThrow(/invalid range/);
  });
});
