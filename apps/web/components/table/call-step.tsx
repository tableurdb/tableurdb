import {
  CALL_METHODS,
  MAX_CALL_HEADERS,
  type CallMethod,
} from "@tableurdb/core";
import {
  Button,
  Checkbox,
  Input,
  Label,
  Select,
  Textarea,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { Plus, X } from "lucide-react";
import { useId, useState } from "react";
import { PartMissing, usePart } from "./automation-part";
import { headerRefusal, headersOfLines } from "./automation-problems";
import { asForm, type CallStep, withBody, withMethod } from "./call-step-model";
import { useHeaderWords } from "./header-words";
import { WithValues } from "./with-values";

/** A call to an address: how, where, what it sends, and what its answer is for (ADR 0282). */
export function CallStepEditor(props: {
  at: string;
  action: CallStep;
  onChange: (action: CallStep) => void;
}) {
  const { t } = useLingui();
  const { action, at, onChange } = props;
  const url = usePart(at, "url");
  const formId = useId();
  const method = action.method ?? "POST";
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1">
        <Select
          aria-label={t`HTTP method`}
          className="h-8 w-28 shrink-0 text-xs"
          value={method}
          onChange={(event) =>
            onChange(withMethod(action, event.target.value as CallMethod))
          }
        >
          {CALL_METHODS.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </Select>
        <WithValues name={t`URL`}>
          <Input
            aria-label={t`URL`}
            {...url.props}
            className="h-8 min-w-0 flex-1 text-xs"
            value={action.url}
            onChange={(event) =>
              onChange({ ...action, url: event.target.value })
            }
          />
        </WithValues>
      </div>
      <PartMissing at={at} part="url" />
      <p className="text-xs text-muted-foreground">
        {t`What follows the host may hold values too:`}{" "}
        <code className="break-all">
          {"https://example.org/orders/{{record_id}}"}
        </code>
      </p>
      {method === "GET" ? (
        <p className="text-xs text-muted-foreground">
          {t`GET only reads: it sends no body, and a trial makes it for real.`}
        </p>
      ) : (
        <>
          <WithValues name={t`Request body`}>
            <Textarea
              aria-label={t`Request body`}
              placeholder={
                method === "DELETE"
                  ? t`Empty: nothing is sent`
                  : t`Empty: the row as JSON`
              }
              className="min-h-16 font-mono text-xs"
              value={action.body ?? ""}
              onChange={(event) =>
                onChange(withBody(action, event.target.value))
              }
            />
          </WithValues>
          {action.body === undefined ? null : (
            <div className="flex items-center gap-2">
              <Checkbox
                id={formId}
                checked={action.form === true}
                onChange={(event) =>
                  onChange(asForm(action, event.target.checked))
                }
              />
              <Label htmlFor={formId} className="text-xs font-normal">
                {t`Send as a form:`}{" "}
                <code>{"name={{name}}&status={{status}}"}</code>
              </Label>
            </div>
          )}
        </>
      )}
      <CallHeaders
        at={at}
        headers={action.headers}
        onChange={(headers) => {
          const { headers: _headers, ...rest } = action;
          onChange(headers ? { ...rest, headers } : rest);
        }}
      />
      <p className="text-xs text-muted-foreground">
        {t`The actions after this one can write what it is answered:`}{" "}
        <code className="break-words">
          {`{{http_status}} {{response}} {{response_<${t`field`}>}} {{response_items_0_id}}`}
        </code>
      </p>
    </div>
  );
}

/** Headers of a call: a name, and a value that may name a secret. */
function CallHeaders(props: {
  at: string;
  headers: Record<string, string> | undefined;
  onChange: (headers: Record<string, string> | undefined) => void;
}) {
  const { t } = useLingui();
  const words = useHeaderWords();
  const [rows, setRows] = useState<Array<[string, string]>>(() =>
    Object.entries(props.headers ?? {}),
  );
  const write = (next: Array<[string, string]>) => {
    setRows(next);
    const { headers } = headersOfLines(next);
    props.onChange(Object.keys(headers).length === 0 ? undefined : headers);
  };
  const { headers, keys } = headersOfLines(rows);
  const names = Object.keys(headers);
  return (
    <div className="flex flex-col gap-1">
      {rows.map((row, index) => {
        const place = names.indexOf(keys[index] ?? "");
        const refused = place < 0 ? null : headerRefusal(names, place);
        return (
          <HeaderLine
            key={index}
            at={`${props.at}.h${String(place)}`}
            line={row}
            why={refused ? words[refused] : undefined}
            onChange={(line) =>
              write(rows.map((kept, at) => (at === index ? line : kept)))
            }
            onRemove={() => write(rows.filter((_, at) => at !== index))}
          />
        );
      })}
      {rows.length < MAX_CALL_HEADERS ? (
        <Button
          size="xs"
          variant="ghost"
          className="self-start"
          onClick={() => write([...rows, ["", ""]])}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
          {t`Add a header`}
        </Button>
      ) : null}
    </div>
  );
}

/** One header of a call, and, once a save was refused, why its name is. */
function HeaderLine(props: {
  at: string;
  line: [string, string];
  why: string | undefined;
  onChange: (line: [string, string]) => void;
  onRemove: () => void;
}) {
  const { t } = useLingui();
  const part = usePart(props.at, "header");
  const [name, value] = props.line;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1">
        <Input
          {...part.props}
          aria-label={t`HTTP header`}
          className="h-8 w-36 text-xs"
          value={name}
          onChange={(event) => props.onChange([event.target.value, value])}
        />
        <WithValues name={t`Header value`}>
          <Input
            aria-label={t`Header value`}
            className="h-8 min-w-0 flex-1 text-xs"
            value={value}
            onChange={(event) => props.onChange([name, event.target.value])}
          />
        </WithValues>
        <Button
          size="icon"
          variant="ghost"
          aria-label={t`Remove`}
          onClick={props.onRemove}
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </Button>
      </div>
      {part.missing ? (
        <p id={`${part.id}-problem`} className="text-xs text-danger">
          {props.why}
        </p>
      ) : null}
    </div>
  );
}
