/**
 * What an application that introduces itself by an address says of itself
 * (ADR 0276): a JSON document at that address, which is its client id. Read
 * when a person is asked to allow it, and kept a few minutes: they read the
 * page, then answer.
 */
import { AppError, ceilingOf, isRedirectAddress } from "@tableurdb/core";
import { z } from "zod";
import { requestOutbound } from "../outbound/index.js";

const KEPT_MS = ceilingOf("protocol.application_kept_ms");
const KEPT_AT_ONCE = ceilingOf("protocol.applications_kept");
const READ_MS = ceilingOf("timeout.application_ms");
const DOCUMENT_BYTES = ceilingOf("application.document_bytes");

export type IntroducedApplication = {
  clientId: string;
  name: string;
  redirectUris: string[];
};

const documentSchema = z.object({
  client_id: z.string(),
  client_name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    // No control character, and nothing that turns the page's reading round.
    .regex(/^[^\p{Cc}\p{Bidi_Control}]*$/u),
  redirect_uris: z.array(z.string()).max(100),
  // It shares no secret with the instance: PKCE alone binds a code to it.
  token_endpoint_auth_method: z.literal("none").default("none"),
});

/** The document's own words, or null when it is not one we can hold to. */
export function applicationOf(
  address: string,
  body: string,
): IntroducedApplication | null {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return null;
  }
  const said = documentSchema.safeParse(json);
  if (!said.success || said.data.client_id !== address) return null;
  // A scheme of an application's own is not one we send a code to: the
  // others of the list still serve.
  const redirectUris = [
    ...new Set(said.data.redirect_uris.filter((uri) => isRedirectAddress(uri))),
  ];
  if (redirectUris.length === 0) return null;
  return { clientId: address, name: said.data.client_name, redirectUris };
}

const kept = new Map<
  string,
  { until: number; application: IntroducedApplication }
>();

/** Forgets what was read: a test's, which answers otherwise the next time. */
export function forgetApplications(): void {
  kept.clear();
}

/**
 * Reads what the application at this address says it is. The caller has
 * checked that its host is one an administrator allowed; the address is
 * reached as any other the instance calls, never on a private network, and
 * what it redirects to is not read: the address is who the application is.
 * A failure is not kept.
 */
export async function readApplication(
  address: string,
  host: string,
): Promise<IntroducedApplication> {
  const now = Date.now();
  const known = kept.get(address);
  if (known && known.until > now) return known.application;
  let answer: Awaited<ReturnType<typeof requestOutbound>>;
  try {
    answer = await requestOutbound({
      url: address,
      method: "GET",
      headers: { accept: "application/json", "user-agent": "TableurDB" },
      maxBytes: DOCUMENT_BYTES,
      timeoutMs: READ_MS,
      followRedirect: false,
    });
  } catch (cause) {
    throw new AppError("application_unreachable", host, { cause });
  }
  if (answer.status !== 200) {
    throw new AppError("application_unreachable", host);
  }
  const application = applicationOf(address, answer.body);
  if (!application) throw new AppError("application_unreadable", host);
  kept.delete(address);
  // The oldest goes first: a map keeps the order its entries came in.
  for (const [oldest] of kept) {
    if (kept.size < KEPT_AT_ONCE) break;
    kept.delete(oldest);
  }
  kept.set(address, { until: now + KEPT_MS, application });
  return application;
}
