import { describe, expect, it } from "vitest";
import {
  oidcAnnouncesOneFactor,
  samlAddresses,
  samlAnnouncesOneFactor,
  samlDisplayName,
  samlRecipientHolds,
  samlSaid,
  samlSessionEnd,
} from "./saml-assertion.js";

const ACS = "https://grid.example.org/auth/saml/acs";
const BEARER = "urn:oasis:names:tc:SAML:2.0:cm:bearer";
const NOW = new Date("2026-11-22T12:00:00Z");
const LATER = "2026-11-22T12:05:00Z";
const EARLIER = "2026-11-22T11:55:00Z";

const confirmation = (attributes: Record<string, string>, method = BEARER) => ({
  $: { Method: method },
  SubjectConfirmationData: [{ $: attributes }],
});
const withConfirmations = (...list: unknown[]) => ({
  Assertion: { Subject: [{ SubjectConfirmation: list }] },
});

describe("samlRecipientHolds", () => {
  it("takes the address of this service, however it is written", () => {
    expect(
      samlRecipientHolds(
        withConfirmations(
          confirmation({ Recipient: ACS, NotOnOrAfter: LATER }),
        ),
        ACS,
        NOW,
      ),
    ).toBe(true);
    expect(
      samlRecipientHolds(
        withConfirmations(
          confirmation({
            Recipient: "https://GRID.example.org:443/auth/saml/acs",
            NotOnOrAfter: LATER,
          }),
        ),
        ACS,
        NOW,
      ),
    ).toBe(true);
  });

  it("refuses an assertion meant for another service", () => {
    expect(
      samlRecipientHolds(
        withConfirmations(
          confirmation({
            Recipient: "https://other.example.org/acs",
            NotOnOrAfter: LATER,
          }),
        ),
        ACS,
        NOW,
      ),
    ).toBe(false);
  });

  it("does not count a confirmation that has expired", () => {
    expect(
      samlRecipientHolds(
        withConfirmations(
          confirmation({ Recipient: ACS, NotOnOrAfter: EARLIER }),
          confirmation({
            Recipient: "https://other.example.org/acs",
            NotOnOrAfter: LATER,
          }),
        ),
        ACS,
        NOW,
      ),
    ).toBe(false);
  });

  it("does not count another method than bearer", () => {
    expect(
      samlRecipientHolds(
        withConfirmations(
          confirmation(
            { Recipient: ACS, NotOnOrAfter: LATER },
            "urn:oasis:names:tc:SAML:2.0:cm:holder-of-key",
          ),
          confirmation({
            Recipient: "https://other.example.org/acs",
            NotOnOrAfter: LATER,
          }),
        ),
        ACS,
        NOW,
      ),
    ).toBe(false);
  });

  it("keeps working with a provider that names no recipient", () => {
    expect(
      samlRecipientHolds(
        withConfirmations(confirmation({ NotOnOrAfter: LATER })),
        ACS,
        NOW,
      ),
    ).toBe(true);
  });

  it("refuses an assertion no bearer confirmation vouches for", () => {
    expect(
      samlRecipientHolds(
        withConfirmations(
          confirmation(
            { Recipient: ACS, NotOnOrAfter: LATER },
            "urn:oasis:names:tc:SAML:2.0:cm:holder-of-key",
          ),
        ),
        ACS,
        NOW,
      ),
    ).toBe(false);
    expect(
      samlRecipientHolds(
        withConfirmations(
          confirmation({ Recipient: ACS, NotOnOrAfter: EARLIER }),
        ),
        ACS,
        NOW,
      ),
    ).toBe(false);
  });

  it("counts a confirmation no longer at the instant it ends", () => {
    expect(
      samlRecipientHolds(
        withConfirmations(
          confirmation({ Recipient: ACS, NotOnOrAfter: NOW.toISOString() }),
        ),
        ACS,
        NOW,
      ),
    ).toBe(false);
  });

  it("takes this service among the recipients of timely confirmations", () => {
    expect(
      samlRecipientHolds(
        withConfirmations(
          confirmation({
            Recipient: "https://other.example.org/acs",
            NotOnOrAfter: LATER,
          }),
          confirmation({ Recipient: ACS, NotOnOrAfter: LATER }),
        ),
        ACS,
        NOW,
      ),
    ).toBe(true);
  });

  it("reads a confirmation with no attributes as none", () => {
    expect(
      samlRecipientHolds(
        withConfirmations({
          SubjectConfirmationData: [{ $: { Recipient: ACS } }],
        }),
        ACS,
        NOW,
      ),
    ).toBe(false);
  });

  it("refuses what is not an assertion", () => {
    expect(samlRecipientHolds(undefined, ACS, NOW)).toBe(false);
    expect(samlRecipientHolds({ Assertion: {} }, ACS, NOW)).toBe(false);
  });
});

describe("samlSessionEnd", () => {
  const statements = (...ends: Array<string | undefined>) => ({
    Assertion: {
      AuthnStatement: ends.map((end) => ({
        $: end ? { SessionNotOnOrAfter: end } : {},
      })),
    },
  });

  it("reads the earliest end the provider sets", () => {
    expect(samlSessionEnd(statements(LATER, EARLIER, undefined))).toEqual(
      new Date(EARLIER),
    );
    expect(samlSessionEnd(statements(EARLIER, undefined, LATER))).toEqual(
      new Date(EARLIER),
    );
  });

  it("has none when the provider sets none", () => {
    expect(samlSessionEnd(statements(undefined))).toBeNull();
    expect(samlSessionEnd({ Assertion: {} })).toBeNull();
  });

  it("refuses an end it cannot read", () => {
    expect(() => samlSessionEnd(statements("tomorrow"))).toThrow();
  });
});

describe("what a provider says of the factors it asked", () => {
  it("reads one factor in an OIDC token", () => {
    expect(oidcAnnouncesOneFactor({ amr: ["pwd"] })).toBe(true);
    expect(oidcAnnouncesOneFactor({ acr: "1" })).toBe(true);
    expect(oidcAnnouncesOneFactor({ acr: "0" })).toBe(true);
    expect(oidcAnnouncesOneFactor({ acr: "urn:example:loa:1fa:pwd" })).toBe(
      true,
    );
  });

  it("reads several, and lets the methods speak before the level", () => {
    expect(oidcAnnouncesOneFactor({ amr: ["pwd", "otp"] })).toBe(false);
    expect(oidcAnnouncesOneFactor({ amr: ["mfa"] })).toBe(false);
    expect(oidcAnnouncesOneFactor({ amr: ["pwd", "otp"], acr: "1" })).toBe(
      false,
    );
    expect(oidcAnnouncesOneFactor({ acr: "2" })).toBe(false);
  });

  it("takes a token that says nothing as saying nothing", () => {
    expect(oidcAnnouncesOneFactor({})).toBe(false);
    expect(oidcAnnouncesOneFactor({ amr: [] })).toBe(false);
    expect(oidcAnnouncesOneFactor({ amr: "pwd" })).toBe(false);
  });

  it("reads only the methods given as text", () => {
    expect(oidcAnnouncesOneFactor({ amr: [42, "PWD"] })).toBe(true);
    expect(oidcAnnouncesOneFactor({ amr: [null, "pwd", "OTP"] })).toBe(false);
  });

  const classRef = (value: unknown) => ({
    Assertion: {
      AuthnStatement: [{ AuthnContext: [{ AuthnContextClassRef: [value] }] }],
    },
  });

  it("reads a password in a SAML assertion", () => {
    expect(
      samlAnnouncesOneFactor(
        classRef("urn:oasis:names:tc:SAML:2.0:ac:classes:Password"),
      ),
    ).toBe(true);
    expect(
      samlAnnouncesOneFactor(
        classRef({
          _: "urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport",
        }),
      ),
    ).toBe(true);
  });

  it("reads a password among several classes, with space around it", () => {
    expect(
      samlAnnouncesOneFactor({
        Assertion: {
          AuthnStatement: [
            {
              AuthnContext: [
                {
                  AuthnContextClassRef: [
                    "urn:oasis:names:tc:SAML:2.0:ac:classes:TimeSyncToken",
                    " urn:oasis:names:tc:SAML:2.0:ac:classes:Password\n",
                  ],
                },
              ],
            },
          ],
        },
      }),
    ).toBe(true);
  });

  it("does not read one factor in another class, or in none", () => {
    expect(samlAnnouncesOneFactor(classRef({}))).toBe(false);
    expect(
      samlAnnouncesOneFactor({
        Assertion: {
          AuthnStatement: [
            {
              AuthnContext: [
                {
                  AuthnContextClassRef:
                    "urn:oasis:names:tc:SAML:2.0:ac:classes:Password",
                },
              ],
            },
          ],
        },
      }),
    ).toBe(false);
    expect(
      samlAnnouncesOneFactor(
        classRef("urn:oasis:names:tc:SAML:2.0:ac:classes:TimeSyncToken"),
      ),
    ).toBe(false);
    expect(
      samlAnnouncesOneFactor(
        classRef("urn:oasis:names:tc:SAML:2.0:ac:classes:unspecified"),
      ),
    ).toBe(false);
    expect(samlAnnouncesOneFactor({ Assertion: {} })).toBe(false);
  });
});

describe("who a SAML provider says the person is", () => {
  const CLAIMS = "http://schemas.xmlsoap.org/ws/2005/05/identity/claims";

  it("reads the addresses, the usual attribute or the NameID before the claims", () => {
    const claim = { [`${CLAIMS}/emailaddress`]: "claim@example.org" };
    const nameID = "name-id@example.org";
    expect(samlAddresses({ email: "a@example.org", nameID, ...claim })).toEqual(
      ["a@example.org", "claim@example.org", nameID],
    );
    expect(samlAddresses({ nameID, ...claim })).toEqual([
      nameID,
      "claim@example.org",
    ]);
    expect(samlAddresses({ nameID: "G-7f3c2", ...claim })).toEqual([
      "claim@example.org",
    ]);
    expect(
      samlAddresses({ nameID: "x", emailAddress: "b@example.org" }),
    ).toEqual(["b@example.org"]);
    expect(samlAddresses({ email: "login", nameID })).toEqual([nameID]);
    expect(samlAddresses({ email: nameID, nameID })).toEqual([nameID]);
  });

  it("finds no address where there is none", () => {
    expect(samlAddresses({ nameID: "G-7f3c2" })).toEqual([]);
    expect(
      samlAddresses({ email: ["a@example.org", "b@example.org"] }),
    ).toEqual([]);
    const inherited = Object.create({ email: "up@example.org" }) as Record<
      string,
      unknown
    >;
    expect(samlAddresses(inherited)).toEqual([]);
  });

  it("reads a whole name, else its two parts, else a loose one", () => {
    const parts = {
      [`${CLAIMS}/givenname`]: " Ada ",
      [`${CLAIMS}/surname`]: "Example",
    };
    expect(samlDisplayName({ displayName: "Ada E.", ...parts })).toBe("Ada E.");
    expect(samlDisplayName({ ...parts, name: "ada" })).toBe("Ada Example");
    expect(samlDisplayName({ [`${CLAIMS}/name`]: "Ada Example" })).toBe(
      "Ada Example",
    );
  });

  it("takes no address and no half for a name", () => {
    expect(
      samlDisplayName({ [`${CLAIMS}/name`]: "ada@example.org" }),
    ).toBeNull();
    expect(samlDisplayName({ givenName: "Ada", displayName: " " })).toBeNull();
    expect(samlDisplayName({})).toBeNull();
  });
});

describe("what an assertion says under an attribute's name", () => {
  const person = {
    issuer: "https://idp.example.org",
    nameID: "ada",
    ward: "North",
    attributes: { ward: "North", sites: ["Lyon", "Paris"] },
  };

  it("gives the attribute's value, one or several", () => {
    expect(samlSaid(person, "ward")).toBe("North");
    expect(samlSaid(person, "sites")).toEqual(["Lyon", "Paris"]);
  });

  it("gives nothing for what the assertion does not hold as an attribute", () => {
    // What the library adds beside the attributes, and what every object answers for.
    for (const name of [
      "issuer",
      "nameID",
      "team",
      "constructor",
      "toString",
    ]) {
      expect(samlSaid(person, name)).toBeUndefined();
    }
    expect(samlSaid({ nameID: "ada" }, "ward")).toBeUndefined();
    expect(samlSaid({ attributes: "ward" }, "length")).toBeUndefined();
  });
});
