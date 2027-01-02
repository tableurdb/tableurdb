import { PAGE_PERSON_HEADER } from "@tableurdb/core";
import { describe, expect, it, vi } from "vitest";
import { PagePerson } from "./page-person";

const ALMA = { id: "a1" };

/** A page drawn for someone, and a server that notes what it is sent. */
function page(session: { id: string; actingAs?: { id: string } } | null) {
  const person = new PagePerson();
  const startAnew = vi.fn();
  let now = session;
  person.follow(() => now, startAnew);
  const sent: Headers[] = [];
  const answers: Response[] = [];
  const ask = person.asking((_url, init) => {
    sent.push(new Headers(init?.headers));
    return Promise.resolve(answers.shift() ?? new Response("{}"));
  });
  const ofAnother = () =>
    answers.push(
      new Response("{}", {
        status: 401,
        headers: { [PAGE_PERSON_HEADER]: "another" },
      }),
    );
  return {
    ask,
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
    const acting = page({ ...ALMA, actingAs: { id: "n2" } });
    await acting.ask("/trpc/rows.read");
    expect(acting.sent[0]?.get(PAGE_PERSON_HEADER)).toBe("n2");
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
    expect(sent).toHaveLength(2);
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
    own.become({ ...ALMA, actingAs: { id: "n2" } });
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

  it("leaves a session that ended to the sign-in page", async () => {
    const { ask, startAnew } = page(ALMA);
    expect((await ask("/trpc/session.current")).ok).toBe(true);
    expect(startAnew).not.toHaveBeenCalled();
  });
});
