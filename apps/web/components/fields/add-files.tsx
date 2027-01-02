import { Button, cn, Spinner } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { type LucideIcon, Plus } from "lucide-react";
import { type ComponentProps, useRef } from "react";

/**
 * Chooses the files to send. While it waits, for others to arrive or for room,
 * it keeps the keyboard: a disabled button loses it to the page, where Escape
 * no longer closes what it was pressed in.
 */
export function AddFiles({
  icon,
  accept,
  busy,
  waits,
  onFiles,
  className,
  ...button
}: {
  icon?: LucideIcon;
  /** The kinds of file the system offers; any when it says none. */
  accept?: string | undefined;
  /** Some are on their way. */
  busy: boolean;
  /** It takes no other for now. */
  waits?: boolean;
  onFiles: (files: File[]) => void;
} & Pick<ComponentProps<typeof Button>, "variant" | "className">) {
  const { t } = useLingui();
  const input = useRef<HTMLInputElement>(null);
  const Icon = icon ?? Plus;
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        accept={accept}
        className="hidden"
        tabIndex={-1}
        aria-hidden
        onChange={(event) => {
          if (event.target.files?.length) onFiles([...event.target.files]);
          event.target.value = "";
        }}
      />
      <Button
        size="sm"
        {...button}
        className={cn(
          "aria-disabled:cursor-default aria-disabled:opacity-50",
          className,
        )}
        aria-disabled={waits || undefined}
        onClick={() => {
          if (!waits) input.current?.click();
        }}
      >
        {busy ? <Spinner /> : <Icon className="h-4 w-4" aria-hidden />}
        {t`Add a file`}
      </Button>
    </>
  );
}
