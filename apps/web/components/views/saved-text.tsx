import { Input, Textarea } from "@tableurdb/ui";
import { type ComponentProps, useState } from "react";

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
 * saves nothing, where it wrote back the words it was opened on.
 */
export function useSavedText({ stored, onSave, refuses }: SavedText) {
  const [typed, setTyped] = useState<{ from: string; text: string }>();
  const shown = stored ?? "";
  return {
    value: typed?.text ?? shown,
    onChange: (event: { target: { value: string } }) => {
      setTyped({ from: typed?.from ?? shown, text: event.target.value });
    },
    onBlur: () => {
      if (!typed) return;
      const text = typed.text.trim();
      if (refuses?.(text)) return;
      setTyped(undefined);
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
