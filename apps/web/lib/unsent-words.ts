import type { SentFile } from "./send-file";
import { holdUntilSent } from "./unsent-changes";

/**
 * A comment being written on a row: the one it answers, or the field of the
 * row it is about, by name.
 */
export type CommentDraft = {
  body: string;
  /** The files sent for it, which it will carry (ADR 0272). */
  files: readonly SentFile[];
  replyTo: string | null;
  field: string | null;
  /** What it was last sent as, and not known to have arrived. */
  sent?: SentAs;
};

/** The id a comment was sent under, and what it said, and where. */
type SentAs = { id: string; said: string };

/** A comment as it now is, or what becomes of it as it then is. */
export type DraftChange = CommentDraft | ((was: CommentDraft) => CommentDraft);

/**
 * The id to send a comment under: the same one as long as it says the same
 * in the same place, so that one sent again, its answer lost, is not made
 * twice. Other words are another comment.
 */
export function sentAs(draft: CommentDraft): SentAs {
  const { body, files, replyTo, field, sent } = draft;
  const keys = files.map((file) => file.key);
  const said = JSON.stringify([body.trim(), keys, replyTo, field]);
  return sent?.said === said ? sent : { id: crypto.randomUUID(), said };
}

/** Whether a comment holds something to send yet: words, or a file. */
export function saysSomething(
  draft: Pick<CommentDraft, "body" | "files">,
): boolean {
  return draft.body.trim() !== "" || draft.files.length > 0;
}

/**
 * What the person signed in wrote and has not sent, kept past the end of
 * their session: they were called away, the session ended meanwhile, and
 * the words are there again once they sign in. Kept in this tab's memory
 * alone, never on the sign-in page, where anyone may be reading; given
 * back to that person only, and forgotten when they sign out or when
 * someone else signs in. Leaving the page would lose them: the browser asks
 * first, while there are any.
 */
export class UnsentWords {
  private writer: string | null = null;
  private comments: Readonly<Record<string, CommentDraft>> = {};
  private texts: readonly string[] = [];
  private forms: Readonly<Record<string, unknown>> = {};
  private release: (() => void) | null = null;

  constructor(private readonly hold: () => () => void = holdUntilSent) {}

  private holdPage(): void {
    if (
      this.texts.length > 0 ||
      Object.keys(this.forms).length > 0 ||
      Object.values(this.comments).some(saysSomething)
    ) {
      this.release ??= this.hold();
    } else {
      this.release?.();
      this.release = null;
    }
  }

  /**
   * Who is signed in, from now on the one whose words are kept. Answers
   * what they were typing when their session ended, once.
   */
  signedIn(person: string): readonly string[] {
    if (this.writer !== person) this.forget();
    this.writer = person;
    const { texts } = this;
    this.texts = [];
    this.holdPage();
    return texts;
  }

  /** The comments this person has begun, by the row each is on. */
  commentsOf(
    person: string | undefined,
  ): Readonly<Record<string, CommentDraft>> {
    return person !== undefined && person === this.writer ? this.comments : {};
  }

  keepComment(rowId: string, draft: CommentDraft): void {
    if (this.writer === null) return;
    const { [rowId]: _, ...others } = this.comments;
    this.comments =
      draft.body || draft.files.length > 0 || draft.replyTo
        ? { ...others, [rowId]: draft }
        : others;
    this.holdPage();
  }

  /** Whether a comment is begun, on any row. */
  holdsComments(): boolean {
    return Object.keys(this.comments).length > 0;
  }

  /** What an editor held when the session ended under it. */
  keepText(text: string): void {
    if (this.writer === null || !text.trim()) return;
    this.texts = [...this.texts, text];
    this.holdPage();
  }

  /** What a form held when the session ended under it, by its own name. */
  keepForm(form: string, held: unknown): void {
    if (this.writer === null) return;
    this.forms = { ...this.forms, [form]: held };
    this.holdPage();
  }

  /** What this person had begun in a form, for it to open on. */
  formOf(person: string | undefined, form: string): unknown {
    return person !== undefined && person === this.writer
      ? this.forms[form]
      : undefined;
  }

  /** The form is there again, and holds the rest itself. */
  formOpened(form: string): void {
    const { [form]: _, ...others } = this.forms;
    this.forms = others;
    this.holdPage();
  }

  forget(): void {
    this.writer = null;
    this.comments = {};
    this.texts = [];
    this.forms = {};
    this.holdPage();
  }
}

/** One per tab. */
export const unsentWords = new UnsentWords();
