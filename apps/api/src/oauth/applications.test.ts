import { AppError } from "@tableurdb/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OutboundAnswer } from "../outbound/index.js";
import {
  applicationOf,
  forgetApplications,
  readApplication,
} from "./applications.js";

const asked = vi.hoisted(() => vi.fn());
vi.mock("../outbound/index.js", () => ({ requestOutbound: asked }));

const HOST = "app.example.org";
const ADDRESS = `https://${HOST}/oauth/client.json`;
const said = {
  client_id: ADDRESS,
  client_name: "Notebook assistant",
  redirect_uris: ["http://localhost/callback"],
  token_endpoint_auth_method: "none",
};
const of = (change: Record<string, unknown> = {}) =>
  applicationOf(ADDRESS, JSON.stringify({ ...said, ...change }));

describe("what an application says of itself", () => {
  it("is its name and the addresses it is sent back to", () => {
    const read = {
      clientId: ADDRESS,
      name: "Notebook assistant",
      redirectUris: ["http://localhost/callback"],
    };
    expect(of()).toEqual(read);
    // What this instance does not use is not held against it.
    expect(
      of({
        token_endpoint_auth_method: undefined,
        logo_uri: "https://app.example.org/logo.png",
        grant_types: ["authorization_code", "urn:example:other"],
        redirect_uris: [
          "notebook://callback",
          "http://localhost/callback",
          "http://localhost/callback",
        ],
      }),
    ).toEqual(read);
  });

  it("is refused when it names another application, or nothing to go back to", () => {
    for (const change of [
      { client_id: `${ADDRESS}?x=1` },
      { client_id: "https://elsewhere.example/oauth/client.json" },
      { client_id: undefined },
      { client_name: "" },
      { client_name: undefined },
      { client_name: "n".repeat(101) },
      { client_name: "Notebook\nassistant" },
      { client_name: "Notebook \u202etnatsissa" },
      { redirect_uris: [] },
      { redirect_uris: ["notebook://callback", "http://app.example.org/cb"] },
      { redirect_uris: "http://localhost/callback" },
      // A proof this instance does not take.
      { token_endpoint_auth_method: "private_key_jwt" },
      { token_endpoint_auth_method: "client_secret_post" },
    ]) {
      expect(of(change), JSON.stringify(change)).toBeNull();
    }
    for (const body of ["", "<!doctype html>", "null", "[]", '"none"']) {
      expect(applicationOf(ADDRESS, body), body).toBeNull();
    }
  });
});

describe("reading it at its address", () => {
  const answers = (
    status: number,
    body: unknown = said,
  ): Promise<OutboundAnswer> =>
    Promise.resolve({ status, headers: {}, body: JSON.stringify(body) });
  const code = (address = ADDRESS) =>
    readApplication(address, HOST).then(
      () => "read",
      (error: unknown) =>
        error instanceof AppError ? [error.code, error.detail] : error,
    );

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    forgetApplications();
    asked.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks once for the few minutes a person takes to answer", async () => {
    asked.mockImplementation(() => answers(200));
    expect((await readApplication(ADDRESS, HOST)).name).toBe(
      "Notebook assistant",
    );
    await readApplication(ADDRESS, HOST);
    expect(asked).toHaveBeenCalledTimes(1);
    // Never a private network, whatever the name leads to.
    const call = asked.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(call).toMatchObject({ url: ADDRESS, method: "GET" });
    expect(call["allowPrivate"]).toBeUndefined();
    expect(call["maxBytes"]).toBe(16_384);
    expect(call["timeoutMs"]).toBe(5_000);
    expect(call["followRedirect"]).toBe(false);

    vi.setSystemTime(Date.now() + 300_001);
    await readApplication(ADDRESS, HOST);
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it("tells an address that does not answer from one that says nothing of use, and keeps neither", async () => {
    asked.mockImplementationOnce(() => Promise.reject(new Error("Timeout")));
    expect(await code()).toEqual(["application_unreachable", HOST]);
    for (const status of [404, 302]) {
      asked.mockImplementationOnce(() => answers(status));
      expect(await code()).toEqual(["application_unreachable", HOST]);
    }
    asked.mockImplementationOnce(() =>
      answers(200, { ...said, client_id: "https://elsewhere.example/x" }),
    );
    expect(await code()).toEqual(["application_unreadable", HOST]);
    asked.mockImplementationOnce(() => answers(200));
    expect(await code()).toBe("read");
  });

  it("keeps the last hundred: an address made up at will takes no more", async () => {
    asked.mockImplementation(({ url }: { url: string }) =>
      answers(200, { ...said, client_id: url }),
    );
    const at = (index: number) => `https://${HOST}/clients/${String(index)}`;
    for (let index = 0; index <= 100; index += 1) await code(at(index));
    expect(asked).toHaveBeenCalledTimes(101);
    await code(at(100));
    await code(at(1));
    expect(asked).toHaveBeenCalledTimes(101);
    await code(at(0));
    expect(asked).toHaveBeenCalledTimes(102);
  });
});
