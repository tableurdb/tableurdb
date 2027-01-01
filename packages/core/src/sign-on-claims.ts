/**
 * What an identity provider says of a person when it signs them in, read
 * as the values of an attribute (ADR 0234): the claim of an OpenID Connect
 * ID token, or the attribute of a SAML assertion, that an attribute of the
 * catalogue is bound to. No database here.
 */
import { z } from "zod";
import { isEmail } from "./cell-values";
import { ceilingOf } from "./limits";

/**
 * The name of a claim or of an assertion's attribute: `department`, or a
 * URI as some providers write theirs. Printable ASCII, no space.
 */
export const signOnClaimSchema = z.string().regex(/^[\x21-\x7e]{1,200}$/);

/**
 * What tells one person from another (an address, a user name), as two are
 * compared: in lower case, but for the letters outside A to Z. Some of those
 * become a letter of someone else's (U+212A, a k).
 */
export function plainLowerCase(text: string): string {
  return text.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
}

/**
 * The address a provider, a directory or a file gives a person, as an
 * account holds it: in lower case, the spaces around it left out. Null for
 * a text a sign-up would refuse.
 */
export function providedAddress(raw: string): string | null {
  const address = plainLowerCase(raw.trim());
  return isEmail(address) ? address : null;
}

/** The most values an account holds of one attribute. */
const MAX_VALUES = ceilingOf("account.attribute_values");

/**
 * One value of an attribute, as an account holds it, whoever sets it. That
 * many of this length are what an account's values hold together (4,000
 * characters): no other limit is met first.
 */
export const attributeValueSchema = z.string().trim().min(1).max(200);

function textOf(value: unknown): unknown {
  return typeof value === "number" && Number.isFinite(value)
    ? String(value)
    : value;
}

/**
 * The values a claim gives an account: a text, a number, or a list of
 * them, each once, in the provider's order. Anything else says nothing (a
 * boolean, an object, an empty text), and so does a text an account could
 * not hold: a value is never cut, since its beginning may be another
 * ward's name. Past what an account holds, the rest is left out: fewer
 * values reach fewer rows, never more.
 */
export function claimValues(said: unknown): string[] {
  const values: string[] = [];
  for (const item of Array.isArray(said) ? said : [said]) {
    const text = attributeValueSchema.safeParse(textOf(item));
    if (!text.success || values.includes(text.data)) continue;
    if (values.length === MAX_VALUES) break;
    values.push(text.data);
  }
  return values;
}
