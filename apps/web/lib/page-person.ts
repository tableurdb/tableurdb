import { PAGE_PERSON_HEADER, personOfSession } from "@tableurdb/core";

type Session = Parameters<typeof personOfSession>[0];

/**
 * Whose page this is. The browser holds one session for all its tabs: once
 * somebody else has signed in from another one, by their organization or a
 * password, what this page asks would be answered to them, beside what it had
 * read for the person before, and what it sends would be signed by them. So
 * each call says whose page it comes from, and the server refuses one that is
 * not its session's.
 */
export class PagePerson {
  private session: () => Session | null | undefined = () => undefined;
  private startAnew: () => void = () => undefined;
  private left = false;
  private changing = false;

  /** Whose page it is, as it read its session, and how it is loaded anew. */
  follow(
    session: () => Session | null | undefined,
    startAnew: () => void,
  ): void {
    this.session = session;
    this.startAnew = startAnew;
  }

  /**
   * Runs what gives the session other eyes from this very page, until the page
   * has forgotten whose it was. A call on its way then is refused for that
   * alone: it is not answered, and the page stays.
   */
  async change(act: () => Promise<void>): Promise<void> {
    this.changing = true;
    try {
      await act();
    } finally {
      this.changing = false;
    }
  }

  /**
   * A fetch that says whose page it is for. Once the server answers that the
   * session is somebody else's, the page starts anew and no call of this one
   * is answered any more: nothing of theirs is drawn in it.
   */
  asking(
    send: typeof fetch,
  ): (url: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
    const never = () => new Promise<never>(() => undefined);
    return async (url, init) => {
      if (this.left) return never();
      const person = this.person();
      const response = await send(url, saying(person, init));
      if (!response.headers.has(PAGE_PERSON_HEADER)) return response;
      // Refused late, a call of the person before says nothing of this one.
      if (!this.changing && this.person() === person) this.leave();
      return never();
    };
  }

  /** Starts anew once, however many of its calls were refused together. */
  private leave(): void {
    if (this.left) return;
    this.left = true;
    this.startAnew();
  }

  private person(): string | undefined {
    const session = this.session();
    return session ? personOfSession(session) : undefined;
  }
}

/** A call as it was made, with whose page it comes from, once known. */
function saying(
  person: string | undefined,
  init?: RequestInit,
): RequestInit | undefined {
  if (person === undefined) return init;
  const headers = new Headers(init?.headers);
  headers.set(PAGE_PERSON_HEADER, person);
  return { ...init, headers };
}

/** One per tab. */
export const pagePerson = new PagePerson();
