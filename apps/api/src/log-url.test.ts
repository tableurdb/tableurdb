import { describe, expect, it } from "vitest";
import { logUrl, routeNames } from "./log-url.js";

describe("logUrl", () => {
  it("masks the secret part of a secret address", () => {
    expect(logUrl(`/hooks/automations/tdbhook_${"a".repeat(43)}`)).toBe(
      "/hooks/automations/…",
    );
    expect(logUrl(`/ical/tdbcal_${"b".repeat(43)}.ics`)).toBe("/ical/…");
    expect(logUrl("/s/share-token")).toBe("/s/…");
    expect(logUrl("/api/shares/share-token/attachments?field=f")).toBe(
      "/api/shares/…?…",
    );
    expect(logUrl("/invite/abc?next=%2F")).toBe("/invite/…?…");
    expect(logUrl(`/reset/${"c".repeat(43)}`)).toBe("/reset/…");
    expect(logUrl(`/notify/unsubscribe/${"d".repeat(40)}`)).toBe(
      "/notify/unsubscribe/…",
    );
    expect(logUrl(`/signup/${"d".repeat(43)}`)).toBe("/signup/…");
    // The sign-up page itself carries no secret.
    expect(logUrl("/signup?next=%2F")).toBe("/signup?…");
  });

  it("masks the key of a record named in its path", () => {
    expect(logUrl("/api/v1/tables/t1/records/ada%40example.org")).toBe(
      "/api/v1/tables/t1/records/…",
    );
    expect(logUrl("/api/v1/tables/t1/records/42/transition?x=1")).toBe(
      "/api/v1/tables/t1/records/…/transition?…",
    );
    // A list of records names none.
    expect(logUrl("/api/v1/tables/t1/records")).toBe(
      "/api/v1/tables/t1/records",
    );
    expect(logUrl("/api/v1/tables/t1/records/")).toBe(
      "/api/v1/tables/t1/records/",
    );
  });

  it("keeps other paths, without their query string", () => {
    expect(logUrl("/trpc/share.view?input=%7B%22token%22%3A%22x%22%7D")).toBe(
      "/trpc/share.view?…",
    );
    expect(logUrl("/b/1/t/2")).toBe("/b/1/t/2");
    expect(logUrl("/health")).toBe("/health");
    expect(logUrl("/sitemap#x")).toBe("/sitemap?…");
  });
});

describe("routeNames", () => {
  const routes = routeNames(["views.list", "views.save"]);
  for (const route of [
    "/health",
    "/trpc/:path",
    "/api/v1/tables/:tableId/records/:recordId",
    "/assets/*",
  ]) {
    routes.learn(route);
  }

  it("names a request by the route it matched, never by what it asked", () => {
    const route = "/api/v1/tables/:tableId/records/:recordId";
    expect(routes.of("/api/v1/tables/t1/records/ada?x=1", route)).toBe(route);
  });

  it("names the calls of the pages, and no word that is not one", () => {
    const calls = "/trpc/:path";
    expect(routes.of("/trpc/views.list,views.save?batch=1", calls)).toBe(
      "/trpc/views.list,views.save",
    );
    expect(routes.of("/trpc/views.list,s3cret", calls)).toBe(
      "/trpc/views.list,…",
    );
  });

  it("writes of an address no route has the words the routes do", () => {
    expect(
      routes.of("/api/v1/tables/t1/row/ada%40example.org", undefined),
    ).toBe("/api/v1/tables/…/…/…");
    expect(routes.of("/S/share-token?secret=1", undefined)).toBe("/…/…");
    expect(routes.of("/health#part", undefined)).toBe("/health");
    // A route that takes anything says nothing of what it took.
    expect(routes.of("/assets/secret.js", "/assets/*")).toBe("/assets/…");
    expect(routes.of("/:tableId", undefined)).toBe("/…");
  });
});
