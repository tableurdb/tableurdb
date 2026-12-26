import assert from "node:assert/strict";
import { test } from "node:test";
import { withWholePaths } from "./whole-paths.mjs";

const document = {
  openapi: "3.1.0",
  servers: [{ url: "https://localhost:3443/api/v1" }],
  paths: {
    "/tables/{id}/records": { get: { operationId: "listRecords" } },
    "/api/attachments": {
      servers: [{ url: "https://localhost:3443" }],
      post: { operationId: "sendFile" },
    },
  },
};

test("each path is whole, and one address holds them all", () => {
  const whole = withWholePaths(document, "https://localhost:3443");
  assert.deepEqual(whole.servers, [{ url: "https://localhost:3443" }]);
  assert.deepEqual(whole.paths, {
    "/api/v1/tables/{id}/records": { get: { operationId: "listRecords" } },
    "/api/attachments": { post: { operationId: "sendFile" } },
  });
  assert.equal(whole.openapi, "3.1.0");
});

test("a path at another address is refused, not sent elsewhere", () => {
  assert.throws(
    () => withWholePaths(document, "https://localhost:3444"),
    /another address/,
  );
});
