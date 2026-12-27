import { describe, expect, it } from "vitest";
import { isPrivateAddress, isReservedAddress } from "./special-addresses.js";

describe("isReservedAddress", () => {
  it("holds an IPv4 address however IPv6 writes it", () => {
    for (const address of [
      "::",
      "::1",
      "::127.0.0.1",
      "::7f00:1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:0:127.0.0.1",
      "::ffff:0:a9fe:a9fe",
      "64:ff9b::7f00:1",
    ]) {
      expect(isReservedAddress(address, 6), address).toBe(true);
    }
    expect(isReservedAddress("169.254.169.254", 4)).toBe(true);
  });

  it("leaves out the addresses a request may reach", () => {
    for (const address of [
      "2606:4700::6810:85e5",
      "::ffff:93.184.216.34",
      "fd00::1",
    ]) {
      expect(isReservedAddress(address, 6), address).toBe(false);
    }
    expect(isReservedAddress("93.184.216.34", 4)).toBe(false);
    expect(isPrivateAddress("::ffff:10.0.0.1", 6)).toBe(true);
  });
});
