/**
 * `tableurdb health`: whether the API on this machine answers, over HTTPS
 * with its certificate verified (ADR 0029). The probe reaches the loopback
 * but checks the certificate for the name people open (`PUBLIC_URL`),
 * which is the one an operator's certificate is sure to carry; a lapsed or
 * wrong certificate reads as unhealthy. What failed goes to `say`, which a
 * container's health log keeps: nothing else tells an operator why.
 */
import { readFile } from "node:fs/promises";
import { get } from "node:https";
import { isIP } from "node:net";
import { join } from "node:path";
import { checkServerIdentity, rootCertificates } from "node:tls";

type HealthProbe = {
  port: number;
  /** The name the certificate must cover: PUBLIC_URL's host. */
  host: string;
  /** Authorities that may vouch for it. */
  ca: readonly string[];
  /** Told why it is not healthy. */
  say?: (reason: string) => void;
};

/** The host people open, from PUBLIC_URL. */
export function publicHost(env: NodeJS.ProcessEnv, port: number): string {
  const url = new URL(env.PUBLIC_URL || `https://localhost:${String(port)}`);
  return url.hostname.replace(/^\[|\]$/g, "");
}

/**
 * The system's authorities, the instance's own (TLS_DIR), and the
 * operator's certificate chain, whichever exist: the one served, which the
 * application keeps in TLS_DIR, and the one TLS_CERT_FILE holds now.
 */
export async function healthAuthorities(
  env: NodeJS.ProcessEnv,
): Promise<string[]> {
  const folder = env.TLS_DIR || "./data/tls";
  const files = [
    join(folder, "authority.crt"),
    ...(env.TLS_CERT_FILE
      ? [join(folder, "served.crt"), env.TLS_CERT_FILE]
      : []),
  ];
  const found = await Promise.all(
    files.map((file) => readFile(file, "utf8").catch(() => null)),
  );
  return [
    ...rootCertificates,
    ...found.filter((pem): pem is string => pem !== null),
  ];
}

/** 0 when `/health` answers 200 over a verified connection, 1 otherwise. */
export function probeHealth(probe: HealthProbe): Promise<number> {
  const { say = () => undefined } = probe;
  return new Promise((resolve) => {
    const request = get(
      {
        host: "127.0.0.1",
        port: probe.port,
        path: "/health",
        ca: [...probe.ca],
        // The operator's file may hold its certificate and no root, as a
        // company's own authority leaves it: each one named above vouches.
        allowPartialTrustChain: true,
        // SNI takes a name, never an address.
        ...(isIP(probe.host) === 0 ? { servername: probe.host } : {}),
        checkServerIdentity: (_loopback, certificate) =>
          checkServerIdentity(probe.host, certificate),
        timeout: 4_000,
      },
      (response) => {
        response.resume();
        const { statusCode } = response;
        if (statusCode !== 200) say(`/health answered ${String(statusCode)}`);
        resolve(statusCode === 200 ? 0 : 1);
      },
    );
    request.on("timeout", () => request.destroy(new Error("no answer in 4s")));
    request.on("error", (error) => {
      say(`/health not reached: ${error.message}`);
      resolve(1);
    });
  });
}
