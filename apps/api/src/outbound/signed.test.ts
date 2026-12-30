import { describe, expect, it } from "vitest";
import { newSigningSecret, signedHeaders } from "./signed.js";

/** A secret as the convention writes one, around a key that can be read. */
const marked = (key: string) => `whsec_${Buffer.from(key).toString("base64")}`;

const SECRET = marked("the signing key of these tests");
const CALL = {
  id: "msg_an_order",
  at: new Date(1_614_265_330_000),
  body: '{"event":"insert"}',
};

describe("a signed call", () => {
  // What the convention's own library (`standardwebhooks` 1.4.2) signs.
  it("carries the signature the convention gives", () => {
    expect(signedHeaders({ secret: SECRET, ...CALL })).toEqual({
      "webhook-id": CALL.id,
      "webhook-timestamp": "1614265330",
      "webhook-signature": "v1,AdIIhOmi8CQdoB0eSkzwxfvynHLqnZZnK46asjOO440=",
    });
  });

  it("is signed by each former secret too, after the one it has", () => {
    const former = [marked("the one before"), marked("the one before it")];
    const alone = (secret: string) =>
      signedHeaders({ secret, ...CALL })["webhook-signature"];
    // As the convention writes several: apart by a space.
    expect(
      signedHeaders({ secret: SECRET, former, ...CALL })["webhook-signature"],
    ).toBe([SECRET, ...former].map(alone).join(" "));
    expect(
      signedHeaders({ secret: SECRET, former: [], ...CALL })[
        "webhook-signature"
      ],
    ).toBe(alone(SECRET));
  });

  it("signs the id and the time with the body", () => {
    const signature = signedHeaders({ secret: SECRET, ...CALL })[
      "webhook-signature"
    ];
    for (const other of [
      { ...CALL, id: "msg_other" },
      { ...CALL, at: new Date(CALL.at.getTime() + 1000) },
      { ...CALL, body: `${CALL.body} ` },
    ]) {
      expect(
        signedHeaders({ secret: SECRET, ...other })["webhook-signature"],
      ).not.toBe(signature);
    }
  });

  it("takes a secret that was typed as its own characters", () => {
    const typed = "a secret somebody typed";
    expect(signedHeaders({ secret: typed, ...CALL })).toEqual(
      signedHeaders({ secret: marked(typed), ...CALL }),
    );
    // Marked, and not the base64 the mark announces: characters too.
    expect(
      signedHeaders({ secret: "whsec_not base64!", ...CALL })[
        "webhook-signature"
      ],
    ).toMatch(/^v1,[A-Za-z0-9+/]{43}=$/);
  });

  it("makes secrets of 32 bytes, each its own", () => {
    const one = newSigningSecret();
    expect(one).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(newSigningSecret()).not.toBe(one);
  });
});
