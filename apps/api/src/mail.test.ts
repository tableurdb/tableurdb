import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  mailFrom,
  mailNotTaken,
  senderOf,
  refusedForGood,
  sendMail,
  signedText,
  smtpRefusal,
  verifySmtp,
} from "./mail.js";
import { fakeSmtp, mailText } from "./mail.test-helpers.js";

const NOBODY = { sender: null, signature: null };

describe("mailFrom", () => {
  it("leaves the address alone without a sender name", () => {
    expect(mailFrom("no-reply@example.org", NOBODY)).toBe(
      "no-reply@example.org",
    );
  });

  it("puts the sender name before the address", () => {
    expect(
      mailFrom("no-reply@example.org", { sender: "Registre", signature: null }),
    ).toEqual({ name: "Registre", address: "no-reply@example.org" });
  });

  it("keeps a name whole, its comma included", () => {
    expect(mailFrom("Mill, Ltd <no-reply@example.org>", NOBODY)).toEqual({
      name: "Mill, Ltd",
      address: "no-reply@example.org",
    });
  });

  it("replaces a name the address already carried", () => {
    expect(
      mailFrom("Old name <no-reply@example.org>", {
        sender: "Registre",
        signature: null,
      }),
    ).toEqual({ name: "Registre", address: "no-reply@example.org" });
  });
});

describe("senderOf", () => {
  it("reads an address alone or after a name", () => {
    const address = "no-reply@example.org";
    expect(senderOf(` ${address} `)).toEqual({ name: "", address });
    expect(senderOf(`Orders <${address}>`)).toEqual({
      name: "Orders",
      address,
    });
    expect(senderOf(`"Mill, Ltd" <${address}>`)).toEqual({
      name: "Mill, Ltd",
      address,
    });
    expect(senderOf("grid@intranet")?.address).toBe("grid@intranet");
  });

  it("refuses what is neither", () => {
    for (const from of [
      "nobody",
      "Orders no-reply@example.org",
      "Orders <no-reply>",
      "Orders <>",
      "Ann <ann@example.org>, bob@example.org",
      "ann@example.org, bob@example.org",
      "ann@example.org\r\nBcc: bob@example.org",
      "Ann\r\nBcc: bob@example.org <ann@example.org>",
    ]) {
      expect(senderOf(from), from).toBeNull();
    }
  });
});

describe("signedText", () => {
  it("closes the text with the signature, after its mark", () => {
    expect(
      signedText("Hello.\n", { sender: null, signature: "The data team" }),
    ).toBe("Hello.\n\n-- \nThe data team");
  });

  it("adds nothing without a signature", () => {
    expect(signedText("Hello.\n", NOBODY)).toBe("Hello.\n");
  });
});

describe("sendMail", () => {
  let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
  const config = () => ({
    SMTP_HOST: "127.0.0.1",
    SMTP_PORT: smtp.port,
    SMTP_FROM: "no-reply@example.org",
  });

  beforeAll(async () => {
    smtp = await fakeSmtp();
  });
  afterAll(() => smtp.close());

  it("sends under the instance's name, signed", async () => {
    await sendMail(
      config(),
      { sender: "Registre des essais", signature: "L’équipe données" },
      { to: "ada@example.org", subject: "Test", text: "Bonjour." },
    );
    const mail = await smtp.next("ada@example.org");
    const text = mailText(mail);
    expect(text).toMatch(/^From: Registre des essais <no-reply@example\.org>/m);
    expect(text).toContain("Bonjour.\r\n\r\n-- \r\nL’équipe données");
    // The envelope keeps the bare address.
    expect(mail.from).toContain("<no-reply@example.org>");
  });

  it("keeps a name with header characters inside the name", async () => {
    await sendMail(
      config(),
      { sender: 'Acme, "Data" <team>', signature: null },
      { to: "grace@example.org", subject: "Test", text: "Hello." },
    );
    const mail = await smtp.next("grace@example.org");
    const from = /^From: (.*)$/m.exec(mail.data)?.[1] ?? "";
    // One address in the header: the one mail is sent from.
    expect(from.match(/@/g)).toHaveLength(1);
    expect(from).toMatch(/<no-reply@example\.org>\s*$/);
    expect(mail.from).toContain("<no-reply@example.org>");
  });

  it("refuses to send when mail is not set up", async () => {
    await expect(
      sendMail({ SMTP_HOST: "", SMTP_PORT: 25, SMTP_FROM: "" }, NOBODY, {
        to: "ada@example.org",
        subject: "Test",
        text: "Hello.",
      }),
    ).rejects.toMatchObject({ code: "smtp_not_configured" });
  });

  it("sends the bare address and the text as written with no voice", async () => {
    await sendMail(config(), NOBODY, {
      to: "linus@example.org",
      subject: "Test",
      text: "Hello.",
    });
    const text = mailText(await smtp.next("linus@example.org"));
    expect(text).toMatch(/^From: no-reply@example\.org/m);
    expect(text).not.toContain("-- ");
  });

  it("says a program wrote it, unless it goes where someone pointed it", async () => {
    const message = { to: "mary@example.org", subject: "Told", text: "Hello." };
    await sendMail(config(), NOBODY, message);
    expect((await smtp.next("mary@example.org")).data).toMatch(
      /^Auto-Submitted: auto-generated\r?$/m,
    );
    await sendMail(config(), NOBODY, { ...message, unmarked: true });
    expect((await smtp.next("mary@example.org")).data).not.toMatch(
      /^Auto-Submitted:/im,
    );
  });

  it("names a mail that may be sent again by its id, at the sender's host", async () => {
    const message = { to: "ada@example.org", subject: "Once", text: "Hello." };
    await sendMail(
      { ...config(), SMTP_FROM: "Registre <no-reply@mail.example.org>" },
      NOBODY,
      { ...message, id: "4f0c2f6e-7d1b-4f43-9a55-2b1f0c8f1a10" },
    );
    expect((await smtp.next("ada@example.org")).data).toMatch(
      /^Message-ID: <4f0c2f6e-7d1b-4f43-9a55-2b1f0c8f1a10@mail\.example\.org>\r?$/m,
    );
    // Without one, the name is the mail library's own, new each time.
    await sendMail(config(), NOBODY, message);
    expect((await smtp.next("ada@example.org")).data).not.toContain(
      "4f0c2f6e-7d1b-4f43-9a55-2b1f0c8f1a10",
    );
  });
});

// Whether sending the same mail again could pass. The relay's answers are
// real ones, given by the relay of the tests; the shapes it cannot give
// (its account refused, its content refused) are the mail library's own.
describe("refusedForGood, mailNotTaken", () => {
  let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
  const to = "grace@example.org";
  const answered = async (answer: string): Promise<unknown> => {
    smtp.refuse(to, answer, 1);
    return sendMail(
      {
        SMTP_HOST: "127.0.0.1",
        SMTP_PORT: smtp.port,
        SMTP_FROM: "no-reply@example.org",
      },
      NOBODY,
      { to, subject: "Test", text: "Hello." },
    ).then(
      () => "sent",
      (error: unknown) => error,
    );
  };

  beforeAll(async () => {
    smtp = await fakeSmtp();
  });
  afterAll(() => smtp.close());

  it("is said of a recipient or a content the relay will refuse again", async () => {
    expect(refusedForGood(await answered("550 5.1.1 No such mailbox"))).toBe(
      true,
    );
    expect(refusedForGood(await answered("553 5.1.3 Not an address"))).toBe(
      true,
    );
    expect(
      refusedForGood(
        Object.assign(new Error("refused"), {
          code: "EMESSAGE",
          command: "DATA",
          responseCode: 554,
          permanent: true,
        }),
      ),
    ).toBe(true);
  });

  it("knows a mail the relay did not take from one it may have", async () => {
    expect(mailNotTaken(await answered("451 4.7.1 Try again later"))).toBe(
      true,
    );
    expect(mailNotTaken(await answered("550 5.1.1 No such mailbox"))).toBe(
      false,
    );
    // The mail was given, and nothing came back.
    for (const code of ["ETIMEDOUT", "ECONNECTION", "ESOCKET"]) {
      const lost = Object.assign(new Error("lost"), { code, command: "CONN" });
      expect(mailNotTaken(lost), code).toBe(false);
    }
    expect(mailNotTaken("nothing")).toBe(false);
  });

  it("is not said of what may pass later, or is the relay's to put right", async () => {
    // Not now: a mailbox that is full, a sender the relay does not know yet.
    expect(refusedForGood(await answered("451 4.7.1 Try again later"))).toBe(
      false,
    );
    expect(refusedForGood(await answered("452 4.2.2 Mailbox full"))).toBe(
      false,
    );
    // Nothing listens.
    const unreachable: unknown = await sendMail(
      { SMTP_HOST: "127.0.0.1", SMTP_PORT: 9, SMTP_FROM: "a@example.org" },
      NOBODY,
      { to, subject: "Test", text: "Hello." },
    ).catch((error: unknown) => error);
    expect(smtpRefusal(unreachable)).toBe("smtp_unreachable");
    expect(refusedForGood(unreachable)).toBe(false);
    expect(mailNotTaken(unreachable)).toBe(true);
    // The relay's own account, or its sender, refused for good: every
    // mail is, until the instance's settings are put right.
    for (const command of ["AUTH PLAIN", "MAIL FROM"]) {
      expect(
        refusedForGood(
          Object.assign(new Error("refused"), {
            command,
            responseCode: 535,
            permanent: true,
          }),
        ),
      ).toBe(false);
    }
    expect(refusedForGood("not an error")).toBe(false);
    expect(refusedForGood(null)).toBe(false);
  });
});

// What a mail server's refusal is called. The shapes are the mail
// library's own, read off real refusals: a port nothing listens on, a
// name that does not resolve, a server with no STARTTLS, one whose
// certificate is not trusted, a port that speaks no TLS, a wrong password.
describe("smtpRefusal", () => {
  const refusal = (fields: Record<string, unknown>) =>
    Object.assign(new Error("refused"), fields);

  it("says that nothing answers", () => {
    expect(smtpRefusal(refusal({ code: "ESOCKET", syscall: "connect" }))).toBe(
      "smtp_unreachable",
    );
    expect(smtpRefusal(refusal({ code: "EDNS" }))).toBe("smtp_unreachable");
    expect(smtpRefusal(refusal({ code: "ETIMEDOUT" }))).toBe(
      "smtp_unreachable",
    );
    expect(smtpRefusal(refusal({ code: "ECONNECTION" }))).toBe(
      "smtp_unreachable",
    );
  });

  it("says that the connection is not one it can encrypt and verify", () => {
    // No STARTTLS where it is asked for.
    expect(smtpRefusal(refusal({ code: "ETLS", command: "STARTTLS" }))).toBe(
      "smtp_tls",
    );
    // A certificate that is not trusted, or a port that speaks no TLS:
    // the socket fails with nothing of the system in it.
    expect(smtpRefusal(refusal({ code: "ESOCKET" }))).toBe("smtp_tls");
  });

  it("says that the account is refused", () => {
    expect(smtpRefusal(refusal({ code: "EAUTH" }))).toBe("smtp_account");
  });

  it("keeps the general word for what it does not know", () => {
    expect(smtpRefusal(refusal({ code: "EENVELOPE" }))).toBe("invalid_smtp");
    expect(smtpRefusal("not an error")).toBe("invalid_smtp");
  });
});

describe("verifySmtp", () => {
  it("names a port nothing listens on", async () => {
    await expect(
      verifySmtp({
        SMTP_HOST: "127.0.0.1",
        SMTP_PORT: 9,
        SMTP_FROM: "grid@example.org",
      }),
    ).rejects.toMatchObject({ code: "smtp_unreachable" });
  });
});
