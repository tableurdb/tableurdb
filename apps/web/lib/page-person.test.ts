import { PAGE_PERSON_HEADER, personOfSession } from "@tableurdb/core";
import { describe, expect, it, vi } from "vitest";
import { PagePerson } from "./page-person";

const ALMA = { id: "a1" };
const ALMA_AS_NORA = { ...ALMA, actingAs: { id: "n2" } };
const NORA = { id: "n2" };

/** A page drawn for someone, and a server that notes what it is sent. */
function page(session: { id: string; actingAs?: { id: string } } | null) {
  const person = new PagePerson();
  const startAnew = vi.fn(() => true);
  let now = session;
  person.follow(() => now, startAnew);
  const sent: Headers[] = [];
  const answers: Response[] = [];
  const ask = person.asking((_url, init) => {
    sent.push(new Headers(init?.headers));
    return Promise.resolve(answers.shift() ?? new Response("{}"));
  });
  const ofAnother = (met: Parameters<typeof personOfSession>[0] = NORA) =>
    answers.push(
      new Response("{}", {
        status: 401,
        headers: { [PAGE_PERSON_HEADER]: personOfSession(met) },
      }),
    );
  /** A change, which goes as a write. */
  const write = () => ask("/trpc/admin.stopActing", { method: "POST" });
  return {
    ask,
    write,
    sent,
    startAnew,
    ofAnother,
    person,
    become: (next: typeof session) => {
      now = next;
    },
  };
}

/** Whether a call was answered within the page's next moments. */
const settled = (call: Promise<unknown>) =>
  Promise.race([
    call.then(() => true),
    new Promise<false>((resolve) => setTimeout(() => resolve(false), 10)),
  ]);

describe("whose page a call comes from", () => {
  it("is said beside the call's own headers, as whose rights it shows", async () => {
    const own = page(ALMA);
    await own.ask("/trpc/rows.read", { headers: { "accept-language": "fr" } });
    expect(own.sent[0]?.get(PAGE_PERSON_HEADER)).toBe("a1");
    expect(own.sent[0]?.get("accept-language")).toBe("fr");
    const acting = page(ALMA_AS_NORA);
    await acting.ask("/trpc/rows.read");
    expect(acting.sent[0]?.get(PAGE_PERSON_HEADER)).toBe(
      personOfSession(ALMA_AS_NORA),
    );
  });

  it("is not said while the page knows nobody", async () => {
    const nobody = page(null);
    await nobody.ask("/trpc/auth.login");
    expect(nobody.sent[0]?.has(PAGE_PERSON_HEADER)).toBe(false);
  });

  it("starts the page anew once, and answers it nothing more, when the session is somebody else's", async () => {
    const { ask, sent, startAnew, ofAnother } = page(ALMA);
    ofAnother();
    ofAnother();
    const together = [ask("/trpc/rows.read"), ask("/trpc/rows.updateMany")];
    expect(await Promise.all(together.map(settled))).toEqual([false, false]);
    expect(await settled(ask("/trpc/catalog.list"))).toBe(false);
    expect(startAnew).toHaveBeenCalledTimes(1);
    expect(startAnew).toHaveBeenCalledWith({
      own: false,
      asked: false,
      lost: false,
    });
    expect(sent).toHaveLength(2);
  });

  it("tells its own account, which acts as another or no longer does, and asks again while the page stays", async () => {
    const acting = page(ALMA_AS_NORA);
    acting.startAnew.mockReturnValue(false);
    acting.ofAnother(ALMA);
    expect(await settled(acting.ask("/trpc/rows.read"))).toBe(false);
    expect(acting.startAnew).toHaveBeenLastCalledWith({
      own: true,
      asked: false,
      lost: false,
    });
    // Nora's own session is not the administrator's who acts as her.
    const noras = page(ALMA_AS_NORA);
    noras.ofAnother(NORA);
    expect(await settled(noras.ask("/trpc/rows.read"))).toBe(false);
    expect(noras.startAnew).toHaveBeenCalledWith(
      expect.objectContaining({ own: false }),
    );
  });

  it("remembers that a change of its own was refused, whatever it asks next", async () => {
    const acting = page(ALMA_AS_NORA);
    acting.startAnew.mockReturnValue(false);
    for (const call of [
      acting.write,
      () => acting.ask("/trpc/notifications.list"),
    ]) {
      acting.ofAnother(ALMA);
      expect(await settled(call())).toBe(false);
      expect(acting.startAnew).toHaveBeenLastCalledWith({
        own: true,
        asked: false,
        lost: true,
      });
    }
  });

  it("stays where it changes of person itself, whatever was on its way", async () => {
    const own = page(ALMA);
    own.ofAnother();
    await own.person.change(async () => {
      // Refused before the page has heard that its own change was made.
      expect(await settled(own.ask("/trpc/notifications.list"))).toBe(false);
    });
    expect(own.startAnew).not.toHaveBeenCalled();
    // And after: the call was the person's before.
    own.ofAnother();
    const late = own.ask("/trpc/catalog.list");
    own.become(ALMA_AS_NORA);
    expect(await settled(late)).toBe(false);
    expect(own.startAnew).not.toHaveBeenCalled();
    // Somebody else's, from another tab, is still seen; a change that failed
    // leaves that as it was.
    await expect(
      own.person.change(() => Promise.reject(new Error("refused"))),
    ).rejects.toThrow("refused");
    own.ofAnother();
    expect(await settled(own.ask("/trpc/catalog.list"))).toBe(false);
    expect(own.startAnew).toHaveBeenCalledTimes(1);
  });

  it("starts anew where the change it asks for is refused as another's", async () => {
    // Their time as someone is over, or another tab changed it first.
    const late = page(ALMA_AS_NORA);
    late.ofAnother(ALMA);
    const change = late.person.change(async () => {
      await late.write();
    });
    expect(await settled(change)).toBe(false);
    expect(late.startAnew).toHaveBeenCalledWith({
      own: true,
      asked: true,
      lost: true,
    });
  });

  it("leaves a session that ended to the sign-in page", async () => {
    const { ask, startAnew } = page(ALMA);
    expect((await ask("/trpc/session.current")).ok).toBe(true);
    expect(startAnew).not.toHaveBeenCalled();
  });
});
