import { AppError } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import {
  addressRefused,
  certificateCode,
  connectionError,
} from "./connection-error.js";

function coded(code: string, message = code, cause?: unknown): Error {
  return Object.assign(new Error(message, { cause }), { code });
}

describe("why a store could not be reached", () => {
  it("is told from the system's code, however deep a driver wraps it", () => {
    expect(connectionError(coded("DEPTH_ZERO_SELF_SIGNED_CERT"))).toMatchObject(
      { code: "source_tls_failed", detail: "DEPTH_ZERO_SELF_SIGNED_CERT" },
    );
    expect(
      connectionError(
        new Error("selection failed", {
          cause: new Error("network", {
            cause: coded("ERR_TLS_CERT_ALTNAME_INVALID"),
          }),
        }),
      )?.code,
    ).toBe("source_tls_failed");
    expect(connectionError(coded("ECONNREFUSED"))?.code).toBe(
      "source_unreachable",
    );
    // Nobody answers, as behind a firewall: the address is what to check.
    expect(connectionError(coded("ETIMEDOUT"))).toMatchObject({
      code: "source_unreachable",
      detail: "ETIMEDOUT",
    });
    expect(connectionError(coded("ESOCKETTIMEDOUT"))?.code).toBe(
      "source_timeout",
    );
    expect(connectionError(coded("ERR_SSL_WRONG_VERSION_NUMBER"))?.code).toBe(
      "source_tls_unavailable",
    );
    // A server that cuts a TLS hello short speaks none.
    expect(
      connectionError(
        coded(
          "ECONNRESET",
          "Client network socket disconnected before secure TLS connection was established",
        ),
      )?.code,
    ).toBe("source_tls_unavailable");
  });

  it("keeps the driver's error as the cause, and none of its words", () => {
    const raised = coded("ECONNREFUSED", "connect ECONNREFUSED 10.0.0.7:27017");
    const error = connectionError(raised);
    expect(error?.cause).toBe(raised);
    expect(error?.message).not.toContain("10.0.0.7");
  });

  it("names a certificate too weak, and takes any other refusal for one", () => {
    for (const [message, detail] of [
      ["EE certificate key too weak", "CERT_TOO_WEAK"],
      ["CA signature digest algorithm too weak", "CERT_TOO_WEAK"],
      ["permitted subtree violation", "UNSPECIFIED"],
    ] as const) {
      expect(connectionError(coded("UNSPECIFIED", message))).toMatchObject({
        code: "source_tls_failed",
        detail,
      });
    }
  });

  it("says when a server's TLS is too old to be taken", () => {
    expect(
      connectionError(coded("ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION")),
    ).toMatchObject({
      code: "source_tls_too_old",
    });
    // The server's answer came while the driver wrote: Node names the write.
    for (const words of [
      "tlsv1 alert protocol version:ssl/record/rec_layer_s3.c:912:SSL alert number 70",
      "unsupported protocol:ssl/statem/statem_lib.c:2094:",
    ]) {
      expect(
        connectionError(coded("EPROTO", `write EPROTO 1A:error:0A:${words}`)),
      ).toMatchObject({ code: "source_tls_too_old" });
    }
    // Any other failure of a write says nothing of it.
    expect(connectionError(coded("EPROTO", "write EPROTO"))).toBeNull();
  });

  it("is told from any of the addresses tried, when a name has several", () => {
    const tried = new AggregateError([
      coded("ECONNREFUSED"),
      coded("EHOSTUNREACH"),
    ]);
    expect(connectionError(coded("ESOCKET", "failed", tried))).toMatchObject({
      code: "source_unreachable",
      detail: "ECONNREFUSED",
    });
  });

  it("leaves what it does not know to its caller", () => {
    expect(connectionError(new Error("anything else"))).toBeNull();
    expect(connectionError(coded("E_UNKNOWN"))).toBeNull();
    const known = new AppError("source_auth_failed");
    expect(connectionError(known)).toBe(known);
  });
});

describe("a certificate whose driver keeps only the message", () => {
  it("is given back Node's own code", () => {
    for (const [message, code] of [
      [
        "self-signed certificate in certificate chain",
        "SELF_SIGNED_CERT_IN_CHAIN",
      ],
      ["self-signed certificate", "DEPTH_ZERO_SELF_SIGNED_CERT"],
      [
        "unable to verify the first certificate; if the root CA is installed locally, try running Node.js with --use-system-ca",
        "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
      ],
      [
        "unable to get local issuer certificate",
        "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
      ],
      ["certificate has expired", "CERT_HAS_EXPIRED"],
      ["certificate is not yet valid", "CERT_NOT_YET_VALID"],
      [
        "Hostname/IP does not match certificate's altnames: Host: db.example.org. is not in the cert's altnames: DNS:erp.example.org",
        "ERR_TLS_CERT_ALTNAME_INVALID",
      ],
    ] as const) {
      expect(certificateCode(message)).toBe(code);
    }
    expect(certificateCode("write EPROTO")).toBeUndefined();
  });
});

describe("a server that lets no such connection in", () => {
  it("gives the address it saw, and nothing else of what it said", () => {
    for (const [message, address] of [
      [
        'no pg_hba.conf entry for host "192.0.2.7", user "reader", database "erp", SSL encryption',
        "192.0.2.7",
      ],
      [
        "aucune entrée dans pg_hba.conf pour l'hôte « 2001:db8::7 », utilisateur « reader », base de données « erp », chiffrement SSL",
        "2001:db8::7",
      ],
      [
        "Host '192.0.2.7' is not allowed to connect to this MySQL server",
        "192.0.2.7",
      ],
    ] as const) {
      const raised = new Error(message);
      const error = addressRefused(raised);
      expect(error).toMatchObject({
        code: "source_address_refused",
        detail: address,
      });
      expect(error.message).not.toContain("reader");
      expect(error.cause).toBe(raised);
    }
    // A server that resolves names says the host's, which is left out.
    expect(
      addressRefused(new Error("Host 'grid.example.org' is not allowed"))
        .detail,
    ).toBeUndefined();
  });
});
