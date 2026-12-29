import { describe, expect, it } from "vitest";
import { inBaseRoute, router } from "../app/router";

type Drawn = { id: string; fullPath: string; parentRoute?: Drawn };

const routes = Object.values(router.routesById as Record<string, Drawn>);

/** Whether a route is, or is drawn under, the one that finds the base. */
function findsBase(route: Drawn | undefined): boolean {
  if (!route) return false;
  return route.id === inBaseRoute.id || findsBase(route.parentRoute);
}

describe("a base's pages", () => {
  it("are each drawn under the route that asks whether the reader has the base", () => {
    const ofBase = routes.filter((route) => /^\/b\//.test(route.fullPath));
    expect(ofBase.length).toBeGreaterThan(12);
    expect(ofBase.filter((route) => !findsBase(route))).toEqual([]);
    // Administration reads a base by rights of its own.
    expect(
      findsBase(routes.find((route) => /bases\/\$baseId/.test(route.fullPath))),
    ).toBe(false);
  });

  it("leave an address none of them has to the page that says so", () => {
    const [matched] = router.getMatchedRoutes("/b/a-base/nowhere");
    expect(
      matched
        .filter((route) => route.options.notFoundComponent)
        .map((route) => route.id),
    ).toEqual(["__root__"]);
  });
});
