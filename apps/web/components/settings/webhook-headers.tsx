import { MAX_CALL_HEADERS } from "@tableurdb/core";
import { Button, Input } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { Plus, X } from "lucide-react";
import type { HeaderLine } from "./webhook-form-model";

/**
 * The headers a webhook's calls carry: a name and a value each. The values
 * are typed as secrets are, and never read back.
 */
export function WebhookHeaders(props: {
  lines: readonly HeaderLine[];
  /** The id of a line's name, for the refusal that sends there. */
  fieldId: (index: number) => string;
  invalid: (field: string) => true | undefined;
  onChange: (lines: HeaderLine[]) => void;
}) {
  const { t } = useLingui();
  const { fieldId, invalid, lines, onChange } = props;
  const put = (index: number, line: HeaderLine) =>
    onChange(lines.map((kept, at) => (at === index ? line : kept)));
  return (
    <fieldset className="flex flex-col gap-1 text-xs">
      <legend className="mb-1 text-xs font-medium text-muted-foreground">
        {t`HTTP headers`}
      </legend>
      {lines.map(([name, value], index) => (
        <div key={index} className="flex items-center gap-1">
          <Input
            id={fieldId(index)}
            aria-label={t`HTTP header`}
            aria-invalid={invalid(fieldId(index))}
            className="w-44"
            placeholder="Authorization"
            value={name}
            onChange={(event) => put(index, [event.target.value, value])}
          />
          <Input
            aria-label={t`Header value`}
            className="min-w-0 flex-1"
            type="password"
            autoComplete="off"
            value={value}
            onChange={(event) => put(index, [name, event.target.value])}
          />
          <Button
            size="icon"
            variant="ghost"
            aria-label={t`Remove`}
            onClick={() => onChange(lines.filter((_, at) => at !== index))}
          >
            <X className="h-3.5 w-3.5" aria-hidden />
          </Button>
        </div>
      ))}
      {lines.length < MAX_CALL_HEADERS ? (
        <Button
          size="xs"
          variant="ghost"
          className="self-start"
          onClick={() => onChange([...lines, ["", ""]])}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
          {t`Add a header`}
        </Button>
      ) : null}
    </fieldset>
  );
}
