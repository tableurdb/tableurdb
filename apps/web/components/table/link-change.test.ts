import { describe, expect, it } from "vitest";
import {
  linkChange,
  type LinkForm,
  type LinkShown,
  parseEmbedSites,
} from "./link-change";

const link: LinkShown = {
  id: "a",
  protected: true,
  expiresAt: "2027-01-01T00:00:00.000Z",
  ended: false,
  allowCopy: false,
  embedOrigins: ["https://portal.example.org"],
  signedInOnly: false,
};
const untouched: LinkForm = {
  password: "",
  open: false,
  days: "same",
  allowCopy: false,
  sites: ["https://portal.example.org"],
  signedInOnly: false,
};

describe("linkChange", () => {
  it("sends nothing of what was not touched", () => {
    expect(linkChange(link, untouched)).toEqual({});
    expect(
      linkChange(
        { ...link, allowCopy: undefined, embedOrigins: undefined },
        { ...untouched, allowCopy: true, sites: ["https://a.example"] },
      ),
    ).toEqual({});
  });

  it("sends another password, or that there is none any more", () => {
    expect(
      linkChange(link, { ...untouched, password: "another passphrase" }),
    ).toEqual({ password: "another passphrase" });
    expect(
      linkChange(link, { ...untouched, password: "typed first", open: true }),
    ).toEqual({ password: null });
  });

  it("sends an end in days, or the longest there is", () => {
    expect(linkChange(link, { ...untouched, days: "30" })).toEqual({
      expiresInDays: 30,
    });
    expect(linkChange(link, { ...untouched, days: "" })).toEqual({
      expiresInDays: null,
    });
  });

  it("sends the copying and the sites that differ, none included", () => {
    expect(linkChange(link, { ...untouched, allowCopy: true })).toEqual({
      allowCopy: true,
    });
    expect(linkChange(link, { ...untouched, sites: [] })).toEqual({
      embedOrigins: [],
    });
  });

  it("sends whom it opens for when that differs, both ways", () => {
    expect(linkChange(link, { ...untouched, signedInOnly: true })).toEqual({
      signedInOnly: true,
    });
    expect(linkChange({ ...link, signedInOnly: true }, untouched)).toEqual({
      signedInOnly: false,
    });
  });
});

describe("parseEmbedSites", () => {
  it("reads the sites typed, apart by spaces, commas, or lines", () => {
    expect(
      parseEmbedSites(
        " https://portal.example.org,https://wiki.example.org\nhttps://intranet.example ",
      ),
    ).toEqual([
      "https://portal.example.org",
      "https://wiki.example.org",
      "https://intranet.example",
    ]);
    expect(parseEmbedSites("  ")).toEqual([]);
  });
});
