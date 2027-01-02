import { CELL_TEXT_LIMITS, isEmail, isHttpUrl } from "@tableurdb/core";
import { cn } from "@tableurdb/ui";
import { Marked, type Token, type Tokens } from "marked";
import type { ReactNode } from "react";
import { TickedBox, UntickedBox } from "./cell-value";

/**
 * The most marks of bold, italics or struck words read in one paragraph.
 * Each one that opens is compared to all that follow it: a text of the most
 * a field keeps, made of them alone, held the page for seconds.
 */
const MOST_MARKS = 200;

/**
 * The most cells a table has for each character typed. Its lines are filled up
 * to its width: a few thousand short ones under a thousand columns held the
 * page for minutes, then closed it.
 */
const MOST_CELLS = 4;

/**
 * Reads the marks people type, and only those. What would hide a part of the
 * text, or take a line for what its writer did not mean, stays as written:
 * HTML, a link's address kept elsewhere in the text, a line set in by four
 * spaces, a line underlined by the next. A line ends where it was ended.
 */
const reader = new Marked({
  gfm: true,
  breaks: true,
  tokenizer: {
    code: () => undefined,
    def: () => undefined,
    html: () => undefined,
    lheading: () => undefined,
    table(src) {
      const head = this.rules.other.tableHeader.exec(src);
      const table = head && this.rules.block.table.exec(src);
      if (!table) return false;
      const columns = (head[2] ?? "").split("|").length;
      const cells = columns * table[0].split("\n").length;
      return cells > MOST_CELLS * table[0].length ? undefined : false;
    },
  },
  hooks: {
    emStrongMask: (paragraph) =>
      (paragraph.match(/[*_~]+/g)?.length ?? 0) > MOST_MARKS
        ? paragraph.replace(/[*_~]/g, " ")
        : paragraph,
  },
});

/** Quotes and lists held in one another past this are drawn as written. */
const DEEPEST = 12;

function blocksOf(text: string): Token[] | null {
  // A client's own column may hold more than a field keeps.
  if (text.length > CELL_TEXT_LIMITS.long_text) return null;
  try {
    return reader.lexer(text);
  } catch {
    // Thousands of quotes in one another: more than a reader can follow.
    return null;
  }
}

/** The words a link shows, without what they are drawn in. */
function wordsOf(tokens: readonly Token[]): string {
  return tokens
    .map((token) =>
      "tokens" in token && token.tokens
        ? wordsOf(token.tokens)
        : token.type === "text"
          ? token.raw
          : "text" in token
            ? String(token.text)
            : "",
    )
    .join("");
}

/** Signs that turn what follows them round: the words read as another address. */
const TURNED = /[\u202d\u202e]/;

/**
 * Whether the words name no other site than `host`. They are read as the eye
 * does, without the signs nobody sees, and an address that cannot be read is
 * another site's.
 */
function nameNoOther(words: string, host: string): boolean {
  if (TURNED.test(words)) return false;
  const addresses =
    words
      .replace(/\p{Cf}/gu, "")
      .match(
        /(?:https?:\/\/|\bwww\.)[^\s/?#"'()<>,;!]*[^\s/?#"'()<>,;!.:]/gi,
      ) ?? [];
  return addresses
    .map((address) => address.replace(/^www\./i, "https://www."))
    .every((address) => isHttpUrl(address) && new URL(address).host === host);
}

/**
 * Where a link leads, or null for one that is not followed: an address that
 * is neither the web's nor a mailbox, or words that hold the address of
 * another site than the one it opens.
 */
function followed({ href, tokens }: Tokens.Link | Tokens.Image): string | null {
  const mailbox = href.startsWith("mailto:");
  if (mailbox ? !isEmail(href.slice(7)) : !isHttpUrl(href)) return null;
  const site = mailbox ? "" : new URL(href).host;
  return nameNoOther(wordsOf(tokens), site) ? href : null;
}

function Address({
  token,
  children,
}: {
  token: Tokens.Link | Tokens.Image;
  children: ReactNode;
}) {
  const href = followed(token);
  if (href === null) return token.raw;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-primary underline wrap-anywhere"
      // A click on the text around it opens the editor.
      onClick={(event) => event.stopPropagation()}
    >
      {children}
    </a>
  );
}

function wordsDrawn(tokens: readonly Token[], depth: number): ReactNode[] {
  return tokens.map((token, index) => (
    <Words key={index} token={token} depth={depth} />
  ));
}

/** A piece of a line: words, in bold, a link, code. */
function Words({ token, depth }: { token: Token; depth: number }): ReactNode {
  if (depth > DEEPEST) return token.raw;
  const inside = () =>
    "tokens" in token && token.tokens
      ? wordsDrawn(token.tokens, depth + 1)
      : "text" in token
        ? String(token.text)
        : token.raw;
  switch (token.type) {
    case "text":
      // As typed: `text` is ready for HTML where it holds a reference.
      return "tokens" in token && token.tokens ? inside() : token.raw;
    case "escape":
      return inside();
    case "strong":
      return <strong className="font-semibold">{inside()}</strong>;
    case "em":
      return <em>{inside()}</em>;
    case "del":
      return <del>{inside()}</del>;
    case "codespan":
      return (
        <code className="rounded-sm bg-muted px-1 font-mono text-xs contrast-edge">
          {inside()}
        </code>
      );
    case "br":
      return <br />;
    case "checkbox":
      return (
        <span className="mr-1.5 inline-flex align-text-bottom">
          {(token as Tokens.Checkbox).checked ? <TickedBox /> : <UntickedBox />}
        </span>
      );
    case "link":
      return <Address token={token as Tokens.Link}>{inside()}</Address>;
    case "image": {
      // Never fetched: the address of who reads would go to its site.
      const image = token as Tokens.Image;
      return <Address token={image}>{image.text || image.href}</Address>;
    }
    default:
      return token.raw;
  }
}

const HEADINGS = ["h3", "h4", "h5", "h6"] as const;

function blocksDrawn(tokens: readonly Token[], depth: number): ReactNode[] {
  return tokens.map((token, index) => (
    <Block key={index} token={token} depth={depth} />
  ));
}

/** A block of the text: a title, a paragraph, a list, a table. */
function Block({ token, depth }: { token: Token; depth: number }): ReactNode {
  if (depth > DEEPEST) {
    return <p className="whitespace-pre-wrap">{token.raw}</p>;
  }
  switch (token.type) {
    case "space":
      return null;
    case "heading": {
      // Under the row's own name, which is the page's second level.
      const { depth: level, tokens } = token as Tokens.Heading;
      const Title = HEADINGS[Math.min(level, HEADINGS.length) - 1] ?? "h6";
      return (
        <Title
          className={cn(
            "font-semibold not-first:mt-1",
            level === 1 ? "text-base" : "text-sm",
          )}
        >
          {wordsDrawn(tokens, depth + 1)}
        </Title>
      );
    }
    case "paragraph":
      return <p>{wordsDrawn((token as Tokens.Paragraph).tokens, depth + 1)}</p>;
    case "blockquote":
      return (
        <blockquote className="flex flex-col gap-2 border-l-2 border-border pl-3 text-muted-foreground">
          {blocksDrawn((token as Tokens.Blockquote).tokens, depth + 1)}
        </blockquote>
      );
    case "list": {
      const list = token as Tokens.List;
      const items = list.items.map((item, index) => (
        <li key={index} className={item.task ? "-ml-5 list-none" : undefined}>
          {blocksDrawn(item.tokens, depth + 1)}
        </li>
      ));
      return list.ordered ? (
        <ol
          className="flex list-decimal flex-col gap-0.5 pl-6"
          start={list.start === "" ? undefined : list.start}
        >
          {items}
        </ol>
      ) : (
        <ul className="flex list-disc flex-col gap-0.5 pl-5">{items}</ul>
      );
    }
    case "code":
      return (
        <pre className="rounded-sm bg-muted px-2 py-1.5 font-mono text-xs wrap-anywhere whitespace-pre-wrap contrast-edge">
          {(token as Tokens.Code).text}
        </pre>
      );
    case "hr":
      return <hr className="border-border" />;
    case "table": {
      const table = token as Tokens.Table;
      const cell = (item: Tokens.TableCell) =>
        cn(
          "border border-border px-2 py-1 align-top wrap-anywhere",
          item.align === "right"
            ? "text-right"
            : item.align === "center"
              ? "text-center"
              : "text-left",
        );
      return (
        <table className="border-collapse self-start text-xs">
          <thead className="bg-muted">
            <tr>
              {table.header.map((item, index) => (
                <th key={index} scope="col" className={cell(item)}>
                  {wordsDrawn(item.tokens, depth + 1)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, at) => (
              <tr key={at}>
                {row.map((item, index) => (
                  <td key={index} className={cell(item)}>
                    {wordsDrawn(item.tokens, depth + 1)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
    }
    default:
      // A list's item holds its words with no paragraph around them.
      return <Words token={token} depth={depth} />;
  }
}

/** A long text drawn from its Markdown. What it holds is never changed. */
export default function FormattedText({ text }: { text: string }) {
  const blocks = blocksOf(text);
  return blocks === null ? (
    <span className="break-words whitespace-pre-wrap">{text}</span>
  ) : (
    <div className="flex min-w-0 flex-col gap-2 break-words">
      {blocksDrawn(blocks, 0)}
    </div>
  );
}
