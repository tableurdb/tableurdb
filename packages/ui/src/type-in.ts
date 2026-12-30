/**
 * Writes a text in a field as a key pressed there would, over what lies from
 * `start` to `end`: all of it, unless told. What listens to the field hears it
 * typed, and the caret ends after it.
 */
export function typeIn(
  field: HTMLInputElement | HTMLTextAreaElement,
  text: string,
  start = 0,
  end = field.value.length,
) {
  const key = { inputType: "insertText", data: text, bubbles: true };
  field.focus({ preventScroll: true });
  field.dispatchEvent(
    new InputEvent("beforeinput", { ...key, cancelable: true }),
  );
  field.setRangeText(text, start, end, "end");
  field.dispatchEvent(new InputEvent("input", key));
}
