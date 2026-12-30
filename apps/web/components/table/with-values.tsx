/** A text of an automation, and the button that puts a value in it where its caret is. */
import {
  Button,
  ListPicker,
  type PickerOption,
  Popover,
  PopoverContent,
  PopoverTrigger,
  typeIn,
} from "@tableurdb/ui";
import { DASHBOARD_KEY, FIGURE_KEY, LINK_KEY } from "@tableurdb/core";
import { useLingui } from "@lingui/react/macro";
import { Braces } from "lucide-react";
import { toast } from "sonner";
import {
  createContext,
  type ReactNode,
  use,
  useEffect,
  useRef,
  useState,
} from "react";
import { DAY_AHEAD, type Offer, valuesOffered } from "./offered-values";

/** What the texts of an action can put in; none where nothing says so. */
export const Offered = createContext<Offer | null>(null);

/** What the keys of a run are called, for who chooses one. */
function useKeyWords(): Record<string, string | undefined> {
  const { t } = useLingui();
  return {
    record_id: t`Identifier of the row`,
    record_url: t`Address of the row`,
    table: t`Name of the table`,
    now: t`Now`,
    today: t`Today`,
    [DAY_AHEAD]: t`In 14 days: write any other number`,
    comment_text: t`What the comment says`,
    comment_by: t`Who commented`,
    comment_field: t`Field commented on`,
    [FIGURE_KEY]: t`Figure, as it was read`,
    body: t`What the call sent, whole`,
    [DASHBOARD_KEY]: t`Figures of the dashboard read`,
    [LINK_KEY]: t`Link made to the form`,
    created_record_id: t`Identifier of the row created`,
    created_record_url: t`Address of the row created`,
    http_status: t`Status the call was answered`,
    response: t`What the call was answered, whole`,
  };
}

export function WithValues(props: {
  /** What the text is called, which the button's name ends with. */
  name: string;
  /** The text's control: one field. */
  children: ReactNode;
}) {
  const { t } = useLingui();
  const offer = use(Offered);
  const words = useKeyWords();
  const holder = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const chosen = useRef<string | null>(null);
  /** A text nobody has been in has no caret yet: a value goes to its end. */
  const entered = useRef(false);
  useEffect(() => {
    const key = chosen.current;
    if (open || key === null) return;
    chosen.current = null;
    const field = holder.current?.querySelector<
      HTMLInputElement | HTMLTextAreaElement
    >("input, textarea");
    if (!field) return;
    // Once the list has given the keyboard back to its button, which it does
    // at the next frame, and the pointer's press has had its own effect.
    requestAnimationFrame(() => {
      const { selectionStart, selectionEnd, value, maxLength } = field;
      const start = (entered.current ? selectionStart : null) ?? value.length;
      const end = (entered.current ? selectionEnd : null) ?? start;
      const text = `{{${key}}}`;
      if (
        maxLength >= 0 &&
        value.length - (end - start) + text.length > maxLength
      ) {
        toast.error(t`No room left: ${{ max: maxLength }} characters at most`);
        return;
      }
      typeIn(field, text, start, end);
    });
  }, [open, t]);
  if (!offer) return props.children;
  const options = (): PickerOption[] =>
    valuesOffered(offer).map(({ key, field, value }) => {
      const label = field ?? words[key] ?? key;
      return {
        id: key,
        textValue: `${label} ${key}`,
        children: label,
        description: (
          <>
            <code>{`{{${key}}}`}</code>
            {value === undefined ? null : ` · ${value}`}
          </>
        ),
      };
    });
  return (
    <div ref={holder} className="flex min-w-0 flex-1 items-start gap-1">
      <div
        className="min-w-0 flex-1"
        onFocus={() => {
          entered.current = true;
        }}
      >
        {props.children}
      </div>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          setSearch("");
        }}
      >
        <PopoverTrigger>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t`Insert a value: ${{ name: props.name }}`}
          >
            <Braces className="h-3.5 w-3.5" aria-hidden />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="max-h-96 w-80 p-0"
          aria-label={t`Values`}
        >
          <ListPicker
            label={t`Search a value`}
            listLabel={t`Values`}
            inputValue={search}
            onInputChange={setSearch}
            filter
            options={open ? options() : []}
            selectionMode="single"
            selected={[]}
            onToggle={(key) => {
              chosen.current = key;
              setOpen(false);
              setSearch("");
            }}
            empty={t`No value matches`}
          />
        </PopoverContent>
      </Popover>
    </div>
  );
}
