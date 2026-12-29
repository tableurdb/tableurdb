import { describe, expect, it } from "vitest";
import {
  authorizationServerMetadata,
  clientProof,
  mcpChallenge,
  protectedResourceMetadata,
} from "./routes.js";

const basic = (id: string, secret: string) =>
  `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;

describe("clientProof", () => {
  it("reads the client from the form when no header is sent", () => {
    expect(
      clientProof(undefined, { client_id: "tdbc_a", client_secret: "tdbs_b" }),
    ).toEqual({ clientId: "tdbc_a", clientSecret: "tdbs_b", header: false });
  });

  it("reads the client from a Basic header, its parts form-encoded", () => {
    expect(clientProof(basic("tdbc_a", "tdbs_b"), {})).toEqual({
      clientId: "tdbc_a",
      clientSecret: "tdbs_b",
      header: true,
    });
    expect(clientProof(basic("a%3Ab", "s+p%2B"), {})).toMatchObject({
      clientId: "a:b",
      clientSecret: "s p+",
    });
  });

  it("refuses a secret sent twice, and a header it cannot read", () => {
    expect(clientProof(basic("tdbc_a", "tdbs_b"), { client_secret: "x" })).toBe(
      "twice",
    );
    expect(clientProof("Bearer tableurdb_token", {})).toBe("unreadable");
    expect(clientProof("Basic", {})).toBe("unreadable");
    expect(
      clientProof(`Basic ${Buffer.from("nocolon").toString("base64")}`, {}),
    ).toBe("unreadable");
    expect(clientProof(basic("tdbc_a", "100%"), {})).toBe("unreadable");
  });
});

describe("authorizationServerMetadata", () => {
  it("names the grant's addresses on the address people open", () => {
    expect(authorizationServerMetadata("https://grid.example.org/")).toEqual({
      issuer: "https://grid.example.org",
      authorization_endpoint: "https://grid.example.org/oauth/authorize",
      token_endpoint: "https://grid.example.org/oauth/token",
      revocation_endpoint: "https://grid.example.org/oauth/revoke",
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: [
        "client_secret_basic",
        "client_secret_post",
        "none",
      ],
      revocation_endpoint_auth_methods_supported: [
        "client_secret_basic",
        "client_secret_post",
        "none",
      ],
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
    });
  });
});

describe("whom to ask for access to the MCP endpoint", () => {
  it("is said at the address its refusal names", () => {
    expect(
      protectedResourceMetadata("https://grid.example.org", "/mcp", null),
    ).toEqual({
      resource: "https://grid.example.org/mcp",
      resource_name: "TableurDB",
      authorization_servers: ["https://grid.example.org"],
      bearer_methods_supported: ["header"],
    });
    const at =
      'resource_metadata="https://grid.example.org/.well-known/oauth-protected-resource/mcp"';
    expect(mcpChallenge("https://grid.example.org/", false)).toBe(
      `Bearer realm="tableurdb", ${at}`,
    );
    expect(mcpChallenge("https://grid.example.org", true)).toBe(
      `Bearer realm="tableurdb", error="invalid_token", ${at}`,
    );
  });
});
