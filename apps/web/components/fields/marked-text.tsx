import { lazy, Suspense } from "react";

/** Loaded with the first text it draws. Without it, the text is as typed. */
const FormattedText = lazy(() =>
  import("./formatted-text").catch(() => ({ default: AsTyped })),
);

function AsTyped({ text }: { text: string }) {
  return <span className="break-words whitespace-pre-wrap">{text}</span>;
}

/** A text drawn from its Markdown; as it was typed, until what draws it is there. */
export function MarkedText({ text }: { text: string }) {
  return (
    <Suspense fallback={<AsTyped text={text} />}>
      <FormattedText text={text} />
    </Suspense>
  );
}
