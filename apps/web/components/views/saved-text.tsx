import { Input, Textarea } from "@tableurdb/ui";
import {
  type ComponentProps,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { useGiveBack } from "../../lib/give-back";

/** A text stored with a view, and how a new one is saved. */
type SavedText = {
  stored: string | undefined;
  onSave: (text: string | undefined) => void;
  /** Whether it is no value to save: it then stays as typed, to be put right. */
  refuses?: ((text: string) => boolean) | undefined;
};

/**
 * A text saved as its field is left. Nobody typing there, the field shows what
 * is stored, someone else's new words too; and left with nothing typed, it
 * saves nothing, where it wrote back the words it was opened on. Gone with its
 * page, the session over, it gives back what was typed.
 */
export function useSavedText({ stored, onSave, refuses }: SavedText) {
  const [typed, setTyped] = useState<{ from: string; text: string }>();
  const shown = stored ?? "";
  const giveBack = useGiveBack();
  // Left and gone at once, as a phone is turned, it is not drawn in between.
  const unsaved = useRef("");
  const gone = useEffectEvent(() => giveBack(unsaved.current));
  useEffect(() => () => gone(), []);
  return {
    value: typed?.text ?? shown,
    onChange: (event: { target: { value: string } }) => {
      const from = typed?.from ?? shown;
      const text = event.target.value;
      setTyped({ from, text });
      unsaved.current = text.trim() === from ? "" : text;
    },
    onBlur: () => {
      if (!typed) return;
      const text = typed.text.trim();
      if (refuses?.(text)) return;
      setTyped(undefined);
      unsaved.current = "";
      if (text !== typed.from) onSave(text || undefined);
    },
  };
}

export function SavedInput({
  stored,
  onSave,
  refuses,
  ...props
}: SavedText & ComponentProps<typeof Input>) {
  return <Input {...props} {...useSavedText({ stored, onSave, refuses })} />;
}

export function SavedTextarea({
  stored,
  onSave,
  ...props
}: SavedText & ComponentProps<typeof Textarea>) {
  return <Textarea {...props} {...useSavedText({ stored, onSave })} />;
}
