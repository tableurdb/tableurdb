import { AppError } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import { oracleSourceError } from "./oracle.js";
import { toOracle } from "./pools.js";

describe("placeholders for Oracle", () => {
  it("bind each place in order, a value repeated or left out as read", () => {
    expect(
      toOracle({
        text: `select '$1', "a$2", $2, $3, $2 from t where y = 'it''s $1'`,
        values: ["one", "two", "three"],
      }),
    ).toEqual({
      text: `select '$1', "a$2", :1, :2, :3 from t where y = 'it''s $1'`,
      values: ["two", "three", "two"],
    });
  });

  it("refuse a place no value fills", () => {
    expect(() =>
      toOracle({ text: "select $2 from dual", values: ["one"] }),
    ).toThrow(AppError);
  });
});

describe("Oracle sign-in errors", () => {
  const failure = (message: string, errorNum?: number) =>
    Object.assign(new Error(message), errorNum ? { errorNum } : {});

  it("say what an administrator can fix", () => {
    expect(
      oracleSourceError(
        failure("ORA-01017: invalid credential or not authorized", 1017),
      ).code,
    ).toBe("source_auth_failed");
    expect(
      oracleSourceError(
        failure(
          "ORA-01045: Login denied. User GRID does not have CREATE SESSION privilege.",
          1045,
        ),
      ).code,
    ).toBe("source_auth_failed");
    expect(
      oracleSourceError(
        failure(
          "ORA-28009: connection as SYS should be as SYSDBA or SYSOPER",
          28009,
        ),
      ).code,
    ).toBe("source_admin_account");
    expect(
      oracleSourceError(
        failure(
          "NJS-506: connection to host 127.0.0.1 port 2484 encountered TLS handshake failure.",
        ),
      ).code,
    ).toBe("source_tls_failed");
    expect(
      oracleSourceError(failure("NJS-123: call timeout of 15000 ms exceeded"))
        .code,
    ).toBe("source_timeout");
    expect(
      oracleSourceError(failure("ORA-12514: Cannot connect", 12514)).code,
    ).toBe("source_unknown_database");
    expect(
      oracleSourceError(
        failure(
          'NJS-518: cannot connect to Oracle Database. Service "ERP" is not registered with the listener at host 10.0.0.9 port 2484.',
        ),
      ).code,
    ).toBe("source_unknown_database");
    expect(
      oracleSourceError(
        failure(
          'NJS-510: connection to host 10.0.0.9 port 2484 timed out. Request exceeded "connectTimeout" of 10 seconds.',
        ),
      ),
    ).toMatchObject({ code: "source_unreachable", detail: "ETIMEDOUT" });
  });

  it("keep anything else as unreachable, never as the thick client", () => {
    const unreachable = oracleSourceError(
      failure(
        "NJS-503: connection to host 10.0.0.9 port 1521 could not be established.",
      ),
    );
    expect(unreachable.code).toBe("source_unreachable");
    expect(unreachable.detail).toBeUndefined();
  });

  it("read the cause of a failed connection, never its host or its random id", () => {
    const closed = (host: string, id: string) =>
      oracleSourceError(
        failure(
          `NJS-503: connection to host ${host} port 1521 could not be established. (CONNECTION_ID=${id})\nconnect ECONNREFUSED 10.0.0.9:1521`,
        ),
      ).code;
    expect(closed("10.0.0.9", "q1TlS0xkT7yWb2mZr5vN3A==")).toBe(
      "source_unreachable",
    );
    expect(closed("tls.example.org", "q1ab0xkT7yWb2mZr5vN3A==")).toBe(
      "source_unreachable",
    );
    // A certificate refused is said in the cause.
    expect(
      oracleSourceError(
        failure(
          "NJS-501: connection to host 10.0.0.9 port 2484 terminated unexpectedly. (CONNECTION_ID=q1ab0xkT7yWb2mZr5vN3A==)\nself-signed certificate in certificate chain",
        ),
      ).code,
    ).toBe("source_tls_failed");
  });
});
