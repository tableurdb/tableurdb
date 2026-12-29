import { describe, expect, it } from "vitest";
import {
  APPLICATION_ADDRESS_MAX_LENGTH,
  applicationHost,
  isLoopbackAddress,
  isRedirectAddress,
  isRegisteredRedirect,
  redirectAddresses,
  typedHosts,
} from "./oauth-redirect";

describe("the address an application is sent back to", () => {
  it("is HTTPS, or HTTP on the machine itself", () => {
    for (const address of [
      "https://app.example.org/callback",
      "https://app.example.org/callback?from=grid",
      "http://127.0.0.1:8765/callback",
      "http://localhost/callback",
      "http://[::1]:8765",
    ]) {
      expect(isRedirectAddress(address), address).toBe(true);
    }
  });

  it("is refused elsewhere, with a fragment, an account, or a backslash", () => {
    for (const address of [
      "http://app.example.org/callback",
      "http://127.0.0.1.example.org/callback",
      "https://app.example.org/callback#part",
      "https://someone:secret@app.example.org/callback",
      // A browser reads the host as other.example, and the rest as the path.
      "https://other.example\\@app.example.test/cb",
      "https://app.example.test%5c@other.example/cb",
      "javascript:alert(1)",
      "app.example.org/callback",
      "https://",
      `https://app.example.org/${"a".repeat(2_000)}`,
      "",
    ]) {
      expect(isRedirectAddress(address), address).toBe(false);
    }
  });

  it("is typed one per line, blanks and repeats left out", () => {
    expect(
      redirectAddresses(
        " https://app.example.org/a \r\n\nhttps://app.example.org/b\nhttps://app.example.org/a\n",
      ),
    ).toEqual(["https://app.example.org/a", "https://app.example.org/b"]);
    expect(redirectAddresses(" \n ")).toEqual([]);
  });
});

describe("the address an answer goes back to", () => {
  const registered = [
    "https://app.example.org/callback",
    "http://localhost/callback",
    "http://127.0.0.1:33418/",
  ];

  it("is one of those registered, character for character", () => {
    expect(
      isRegisteredRedirect("https://app.example.org/callback", registered),
    ).toBe(true);
    for (const address of [
      "https://app.example.org/callback/",
      "https://app.example.org/callback?x=1",
      "https://app.example.org:8443/callback",
      "https://elsewhere.example/callback",
      "javascript:alert(1)//",
      "",
    ]) {
      expect(isRegisteredRedirect(address, registered), address).toBe(false);
    }
  });

  it("takes any port of the machine's own loopback, and nothing else of it", () => {
    for (const address of [
      "http://localhost/callback",
      "http://localhost:51234/callback",
      "http://127.0.0.1:33418/",
      "http://127.0.0.1:40000/",
      "http://127.0.0.1/",
    ]) {
      expect(isRegisteredRedirect(address, registered), address).toBe(true);
    }
    for (const address of [
      // The name of one, the path of the other.
      "http://127.0.0.1:51234/callback",
      "http://localhost:51234/other",
      "http://localhost:51234/callback?x=1",
      "https://localhost:51234/callback",
      "http://localhost.example.org:51234/callback",
      "http://localhost:51234@app.example.org/callback",
    ]) {
      expect(isRegisteredRedirect(address, registered), address).toBe(false);
    }
  });

  it("is told apart when it is on this machine", () => {
    for (const address of [
      "http://[::1]:8000/cb",
      "https://LOCALHOST:8443/cb",
      "https://127.0.0.2/cb",
      "https://app.localhost/cb",
      "https://localhost./cb",
    ]) {
      expect(isLoopbackAddress(address), address).toBe(true);
    }
    for (const address of [
      "https://app.example.org/cb",
      "https://localhost.example.org/cb",
      "https://notlocalhost/cb",
      "https://app.example.org/?at=localhost",
      "not an address",
    ]) {
      expect(isLoopbackAddress(address), address).toBe(false);
    }
  });
});

describe("the address an application introduces itself by", () => {
  it("names the host that answers for it", () => {
    expect(applicationHost("https://app.example.org/oauth/client.json")).toBe(
      "app.example.org",
    );
  });

  it("is refused when a document could have two names, or none", () => {
    for (const address of [
      "tdbc_0123456789",
      "http://app.example.org/client.json",
      "https://app.example.org",
      "https://app.example.org/",
      "https://app.example.org:8443/client.json",
      "https://App.example.org/client.json",
      "https://app.example.org/a/../client.json",
      "https://app.example.org/a/%2e%2e/client.json",
      "https://app.example.org/client.json?x=1",
      "https://app.example.org/client.json?",
      "https://app.example.org/client.json#part",
      "https://someone:secret@app.example.org/client.json",
      "https://app.example.org\\client.json",
      `https://app.example.org/${"a".repeat(APPLICATION_ADDRESS_MAX_LENGTH)}`,
      "https://",
      "",
    ]) {
      expect(applicationHost(address), address).toBeNull();
    }
  });
});

describe("the hosts typed", () => {
  it("are one per line, each once, and taken from a whole address", () => {
    expect(
      typedHosts(
        " App.example.org \n\nhttps://app.example.org/oauth/client.json\nother.example.net, third.example.com\n",
      ),
    ).toEqual(["app.example.org", "other.example.net", "third.example.com"]);
    expect(typedHosts(" \n ")).toEqual([]);
    // What is no host stays as typed, to be named in what is said of it.
    expect(typedHosts("app.example.org/x")).toEqual(["app.example.org/x"]);
  });
});
