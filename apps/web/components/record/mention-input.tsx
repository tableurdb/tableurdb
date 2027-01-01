import { folded, mentionSegments, plainMentions } from "@tableurdb/core";
import { Avatar, cn, Textarea } from "@tableurdb/ui";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { useLingui } from "@lingui/react/macro";
import { composing } from "../../lib/composing";
import type { Collaborator } from "../../lib/types";
import { writtenParts } from "../../lib/written-addresses";
import { mentionedComment, mentionQuery, typedComment } from "./mention-model";
import type { People } from "../../lib/people";

/**
 * A textarea that offers collaborators after `@`. Its value holds each
 * mention with its account, and it shows their names.
 */
export function MentionTextarea({
  value,
  onValueChange,
  people,
  className,
  onKeyDown,
  ...props
}: Omit<ComponentProps<"textarea">, "value" | "onChange"> & {
  value: string;
  onValueChange: (value: string) => void;
  people: People;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // Where the caret goes once the text written for the person is drawn. It
  // is put there with the text: a frame later, letters typed since would
  // already stand elsewhere.
  const place = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (place.current === null) return;
    ref.current?.focus();
    ref.current?.setSelectionRange(place.current, place.current);
    place.current = null;
  });
  const [query, setQuery] = useState<{ start: number; query: string } | null>(
    null,
  );
  const [active, setActive] = useState(0);
  const { t } = useLingui();
  const listId = useId();
  const optionId = (index: number) => `${listId}-${index}`;
  const matches = query
    ? people.members
        .filter((person) =>
          folded(person.displayName).includes(folded(query.query)),
        )
        .slice(0, 6)
    : [];

  function type({ value: text, selectionEnd }: HTMLTextAreaElement) {
    const next = typedComment(value, text, selectionEnd);
    // The field shows what was typed, unless a mention went with it.
    if (plainMentions(next.body) !== text) place.current = next.caret;
    onValueChange(next.body);
    setQuery(mentionQuery(next.body, next.caret));
    setActive(0);
  }

  function pick(person: Collaborator) {
    if (!query) return;
    const caret = ref.current?.selectionStart ?? plainMentions(value).length;
    const next = mentionedComment(value, query.start, caret, person);
    place.current = next.caret;
    onValueChange(next.body);
    setQuery(null);
  }

  return (
    <div className="relative">
      <Textarea
        ref={ref}
        className={className}
        value={plainMentions(value)}
        onChange={(event) => type(event.target)}
        onKeyDown={(event) => {
          if (matches.length > 0 && !composing(event)) {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              setActive(
                (current) => (current + step + matches.length) % matches.length,
              );
              return;
            }
            if (event.key === "Enter" || event.key === "Tab") {
              event.preventDefault();
              const person = matches[active];
              if (person) pick(person);
              return;
            }
            if (event.key === "Escape") {
              event.preventDefault();
              setQuery(null);
              return;
            }
          }
          onKeyDown?.(event);
        }}
        // A press on a suggestion leaves the keyboard in the field: only
        // leaving it for good closes the list, and at once. Closed a moment
        // later, it took away the list of who had come back to type.
        onBlur={() => setQuery(null)}
        // The suggestions are named from the field: the arrows move
        // through them, Enter or Tab inserts the one announced.
        aria-autocomplete="list"
        aria-controls={matches.length > 0 ? listId : undefined}
        aria-activedescendant={
          matches.length > 0 ? optionId(active) : undefined
        }
        {...props}
      />
      {matches.length > 0 ? (
        <ul
          id={listId}
          role="listbox"
          aria-label={t`People to mention`}
          className="absolute bottom-full left-0 z-panel mb-1 w-64 overflow-hidden rounded-sm border border-border bg-card shadow-lg"
        >
          {matches.map((person, index) => (
            <li
              key={person.id}
              id={optionId(index)}
              role="option"
              aria-selected={index === active}
              onMouseDown={(event) => {
                event.preventDefault();
                pick(person);
              }}
              className={cn(
                "flex w-full cursor-default items-center gap-2 px-2 py-1.5 text-left text-sm",
                index === active ? "bg-accent" : "hover:bg-muted",
              )}
            >
              <Avatar name={person.displayName} />
              {person.displayName}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** Words, the addresses among them followed in a tab of their own. */
function WithAddresses({ text }: { text: string }) {
  return writtenParts(text).map((part, index) =>
    part.href ? (
      <a
        key={index}
        href={part.href}
        target="_blank"
        rel="noopener noreferrer"
        className="text-primary underline wrap-anywhere"
      >
        {part.text}
      </a>
    ) : (
      <span key={index}>{part.text}</span>
    ),
  );
}

/** Comment text with mentions shown as chips. */
export function CommentBody({ body }: { body: string }) {
  return (
    <>
      {mentionSegments(body).map((segment, index) =>
        segment.kind === "text" ? (
          <WithAddresses key={index} text={segment.text} />
        ) : (
          <span
            key={index}
            className="rounded bg-accent px-1 font-medium text-accent-foreground"
          >
            @{segment.name}
          </span>
        ),
      )}
    </>
  );
}
