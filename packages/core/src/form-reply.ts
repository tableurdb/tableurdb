/**
 * What a form says once it is answered, and where it leads: its message and
 * its address may put in what the answer holds (`{{name}}`), as a text of an
 * automation does. The page fills them, since it knows what was typed; the
 * instance gives it what it alone knows, where the texts name it.
 */
import { renderAddress, renderTemplate, templateKeys } from "./automation";

/** The key of an answer's row: the identifier the API names it by. */
export const ANSWER_ID_KEY = "record_id";

/** A form's two texts, as its view keeps them: its own, or an ending's. */
export type ReplyTexts = {
  readonly successMessage?: string | undefined;
  readonly redirectUrl?: string | undefined;
};

/**
 * Whether a form may lead to an address once answered: HTTPS, with a host
 * its maker wrote. A key there would let an answer choose the site.
 */
export function isReplyAddress(address: string): boolean {
  // Right after the two slashes: a third one would be passed over, and what
  // follows it taken for the host.
  const [host = ""] = /^https:\/\/[^/?#\\\s]+/i.exec(address) ?? [];
  return host !== "" && !host.includes("{{") && URL.canParse(address);
}

/** What a form's texts put in, by its keys. */
export function replyKeys(form: ReplyTexts | undefined): string[] {
  return templateKeys(
    [form?.successMessage ?? "", form?.redirectUrl ?? ""].join("\n"),
  );
}

/**
 * The two texts filled: the message with what each value `shown` reads as,
 * the address with it as `stored`, percent-encoded, in its path and its query
 * alone (`renderAddress`). An address a value would lead elsewhere, or leave
 * a part of empty, is none: the message is said instead.
 */
export function filledReply(
  form: ReplyTexts,
  values: {
    readonly shown: Readonly<Record<string, string>>;
    readonly stored: Readonly<Record<string, string>>;
  },
): { message: string | undefined; address: string | undefined } {
  const { successMessage, redirectUrl } = form;
  const message =
    successMessage === undefined
      ? undefined
      : renderTemplate(successMessage, values.shown);
  if (redirectUrl === undefined || !isReplyAddress(redirectUrl)) {
    return { message, address: undefined };
  }
  const led = renderAddress(redirectUrl, values.stored);
  return { message, address: "address" in led ? led.address : undefined };
}
