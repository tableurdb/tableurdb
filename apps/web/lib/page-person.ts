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

  /** Whose page it is, as it read its session, and how it is loaded anew. */
  follow(
    session: () => Session | null | undefined,
    startAnew: () => void,
  ): void {
    this.session = session;
    this.startAnew = startAnew;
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
      const response = await send(url, this.said(init));
      if (!response.headers.has(PAGE_PERSON_HEADER)) return response;
      this.leave();
      return never();
    };
  }

  /** Starts anew once, however many of its calls were refused together. */
  private leave(): void {
    if (this.left) return;
    this.left = true;
    this.startAnew();
  }

  /** A call as it was made, with whose page it comes from, once known. */
  private said(init?: RequestInit): RequestInit | undefined {
    const session = this.session();
    if (!session) return init;
    const headers = new Headers(init?.headers);
    headers.set(PAGE_PERSON_HEADER, personOfSession(session));
    return { ...init, headers };
  }
}

/** One per tab. */
export const pagePerson = new PagePerson();
