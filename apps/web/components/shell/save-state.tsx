import { cn } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { AlertCircle, Check, Loader2 } from "lucide-react";
import { useState } from "react";
import { refusedAs, useErrorText } from "../../lib/errors";
import { formatClock } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { reportFailure } from "../../lib/report-failure";
import { MineOrTheirs, Refused } from "./dialogs";
import {
  begun,
  dropped,
  ended,
  saves,
  type SaveMark,
  type SaveMarks,
} from "./save-state-model";

/**
 * In a line with others: as wide as what it says. In a bar short of room
 * (`compact`): its mark's width at least, whether there is a mark or not,
 * and its words in what the line has left; with too little left they fall
 * on a second line, which is not shown, and are still read aloud.
 */
const PLACES = {
  line: "mr-1 inline-flex items-center gap-1 text-xs",
  compact:
    "flex h-5 w-0 min-w-4 flex-1 flex-wrap content-start justify-end gap-x-1 overflow-hidden text-xs leading-5 whitespace-nowrap",
};

/** Whether the last change reached the database, and when. */
export function SaveState(props: {
  status: "idle" | "saving" | "saved" | "error" | undefined;
  savedAt: Date | null | undefined;
  /**
   * Takes no more room once something is saved than before: its words
   * pushed the bar's tools on to another line, and the view under it down,
   * at the first change kept. What was being clicked was then missed.
   */
  compact?: boolean;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const place = props.compact ? PLACES.compact : PLACES.line;
  const mark = "h-3.5 w-3.5 shrink-0";
  const box = props.compact ? "flex h-5 items-center" : "contents";
  if (props.status === "saving") {
    return (
      <span role="status" className={cn(place, "text-muted-foreground")}>
        <span className={box}>
          <Loader2 className={cn(mark, "animate-spin")} aria-hidden />
        </span>
        <span>{t`Saving…`}</span>
      </span>
    );
  }
  if (props.status === "error") {
    return (
      <span role="status" className={cn(place, "text-danger")}>
        <span className={box}>
          <AlertCircle className={mark} aria-hidden />
        </span>
        <span>{t`Save failed`}</span>
      </span>
    );
  }
  if (!props.savedAt) {
    return props.compact ? <span role="status" className={place} /> : null;
  }
  // Routine edits are confirmed here, not by a toast.
  return (
    <span role="status" className={cn(place, "text-muted-foreground")}>
      <span className={box}>
        <Check className={mark} aria-hidden />
      </span>
      <span>{t`Saved at ${{ time: formatClock(props.savedAt, locale) }}`}</span>
    </span>
  );
}

/**
 * Saves a settings page's changes and says how it went beside the
 * controls that asked (`SavedHere`), as a view's bar does for its rows:
 * "Saving…", then "Saved at" and the time, or what the server refused.
 * Nothing goes to a corner of the window.
 */
export function useSaving() {
  const errorText = useErrorText();
  const [marks, setMarks] = useState<SaveMarks>(new Map());
  /** What is said of something refused, which is told to the instance too. */
  const refused = (key: string, cause: unknown, meanwhile: boolean) => {
    reportFailure("error", cause);
    return {
      key,
      status: "error" as const,
      at: null,
      // A refusal the page wrote itself is said as it is, to nobody else.
      refusal: cause instanceof Refused ? cause.message : errorText(cause),
      meanwhile,
    };
  };
  return {
    marks,
    /** Whether something is being saved. */
    busy: saves(marks),
    /** Runs `action` for `key`'s controls; answers whether it went through. */
    save: async (
      key: string,
      action: () => Promise<unknown>,
    ): Promise<boolean> => {
      const from: SaveMark = {
        key,
        status: "saving",
        at: null,
        refusal: null,
      };
      const end = (mark: SaveMark) => {
        setMarks((now) => ended(now, from, mark));
      };
      setMarks((now) => begun(now, from));
      try {
        await action();
        end({ key, status: "saved", at: new Date(), refusal: null });
        return true;
      } catch (cause) {
        end(refused(key, cause, refusedAs(cause, "saved_meanwhile")));
        return false;
      }
    },
    /** Drops what was refused, once `read` gave what someone else saved. */
    drop: async (key: string, read: () => Promise<unknown>) => {
      try {
        await read();
        setMarks((now) => dropped(now, key));
      } catch (cause) {
        // Theirs could not be read: which of the two is kept is still asked.
        const mark = refused(key, cause, true);
        setMarks((now) => new Map(now).set(key, mark));
      }
    },
  };
}

export type Saving = ReturnType<typeof useSaving>;

/**
 * How the last save of `at`'s controls went, drawn beside them. Of what is
 * saved as one `whole`, whoever is refused because someone else saved another
 * says which of the two is kept (ADR 0311).
 */
export function SavedHere(props: {
  saving: Saving;
  at: string;
  whole?: {
    /** Saves what is on screen over theirs. */
    onMine: () => Promise<unknown>;
    /** Reads theirs in its place. */
    onTheirs: () => Promise<unknown>;
  };
}) {
  const { saving, at, whole } = props;
  const mark = saving.marks.get(at);
  if (!mark) return null;
  if (mark.status !== "error") {
    return <SaveState status={mark.status} savedAt={mark.at} />;
  }
  return (
    <div>
      <p role="alert" className="flex items-start gap-1 text-sm text-danger">
        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
        {mark.refusal}
      </p>
      {whole && mark.meanwhile ? (
        <MineOrTheirs
          busy={saving.busy}
          onMine={whole.onMine}
          onTheirs={() => saving.drop(at, whole.onTheirs)}
        />
      ) : null}
    </div>
  );
}
