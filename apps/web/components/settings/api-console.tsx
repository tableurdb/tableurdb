/**
 * Tries the REST API from its documentation page: a request on one table,
 * sent with the reader's own session (the API takes it on this origin, as
 * it takes a token), and the answer as it came. Writes are real, audited
 * like any other. No third-party explorer: nothing leaves the instance.
 */
import { Button, Input, Label, Select, Textarea } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { reach } from "../../lib/reach";
import { RuledSection } from "../shell/notebook-page";
import {
  apiBody,
  type ApiMethod,
  apiMethods,
  type ApiOffers,
} from "./api-offers";

/** The request a method makes on a table: verb, path with its query, body. */
export function apiRequest(
  tableId: string,
  method: ApiMethod,
  input: { query: string; recordId: string; since: string; body: string },
): { verb: string; path: string; body?: string } {
  const records = `/api/v1/tables/${tableId}/records`;
  const query = input.query.trim().replace(/^\?/, "");
  switch (method) {
    case "list":
      return { verb: "GET", path: query ? `${records}?${query}` : records };
    case "summary": {
      const summary = `/api/v1/tables/${tableId}/summary`;
      return { verb: "GET", path: query ? `${summary}?${query}` : summary };
    }
    case "changes": {
      const changes = `/api/v1/tables/${tableId}/changes`;
      const since = input.since.trim();
      return {
        verb: "GET",
        path: since ? `${changes}?since=${encodeURIComponent(since)}` : changes,
      };
    }
    case "get":
      return {
        verb: "GET",
        path: `${records}/${encodeURIComponent(input.recordId.trim())}`,
      };
    case "create":
      return { verb: "POST", path: records, body: input.body };
    case "update":
      return { verb: "PATCH", path: records, body: input.body };
    case "save":
      return { verb: "POST", path: `${records}/by-key`, body: input.body };
    case "delete":
      return {
        verb: "DELETE",
        path: `${records}?records=${encodeURIComponent(input.recordId.trim())}`,
      };
  }
}

type Answer = { status: number; ms: number; text: string };

export function ApiConsole(props: {
  tableId: string;
  /** What the table takes from the reader: nothing else is tried. */
  offers: ApiOffers;
  /** What a text field's example says, in the reader's language. */
  text: string;
  /** A summary of the table to start from. */
  summary: string;
}) {
  const { t } = useLingui();
  const [method, setMethod] = useState<ApiMethod>("list");
  const [queries, setQueries] = useState({
    list: "limit=10",
    summary: props.summary,
  });
  const [recordId, setRecordId] = useState("");
  const [since, setSince] = useState("");
  // Each write starts from a body of its own, and keeps what is typed there.
  const [bodies, setBodies] = useState(() => {
    const start = (write: "create" | "update" | "save") =>
      JSON.stringify(apiBody(write, props.offers, props.text), null, 2);
    return {
      create: start("create"),
      update: start("update"),
      save: start("save"),
    };
  });
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [busy, setBusy] = useState(false);
  const bodyLabel = {
    create: t`Body`,
    update: t`Body (an id per row)`,
    save: t`Body (key: a field of unique values)`,
  };
  const written =
    method in bodyLabel ? (method as keyof typeof bodyLabel) : null;
  const asked = method === "summary" ? "summary" : "list";
  const request = apiRequest(props.tableId, method, {
    query: queries[asked],
    recordId,
    since,
    body: written ? bodies[written] : "",
  });
  const methodLabel: Record<ApiMethod, string> = {
    list: t`List rows (GET)`,
    summary: t`Count and add up rows by group (GET)`,
    get: t`Read a row (GET)`,
    changes: t`What changed since a place (GET)`,
    create: t`Create rows (POST)`,
    update: t`Update rows (PATCH)`,
    save: t`Create or update rows by a key (POST)`,
    delete: t`Delete rows (DELETE)`,
  };

  async function send() {
    setBusy(true);
    const started = performance.now();
    try {
      const response = await reach(request.path, {
        method: request.verb,
        headers: request.body ? { "content-type": "application/json" } : {},
        ...(request.body ? { body: request.body } : {}),
      });
      const text = await response.text();
      let shown = text;
      try {
        shown = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        // Not JSON: shown as it came.
      }
      setAnswer({
        status: response.status,
        ms: Math.round(performance.now() - started),
        text: shown,
      });
    } catch (cause) {
      setAnswer({
        status: 0,
        ms: Math.round(performance.now() - started),
        text: cause instanceof Error ? cause.message : String(cause),
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <RuledSection
      title={t`Try it`}
      description={t`The request goes out with your session, under your rights. A write is real, and recorded like any other.`}
    >
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="api-method">{t`Operation`}</Label>
          <Select
            id="api-method"
            value={method}
            onChange={(event) => setMethod(event.target.value as ApiMethod)}
          >
            {apiMethods(props.offers).map((offered) => (
              <option key={offered} value={offered}>
                {methodLabel[offered]}
              </option>
            ))}
          </Select>
        </div>
        {method === asked ? (
          <div className="flex min-w-64 flex-1 flex-col gap-1">
            <Label htmlFor="api-query">{t`Parameters`}</Label>
            <Input
              id="api-query"
              className="font-mono text-xs"
              value={queries[asked]}
              onChange={(event) =>
                setQueries((kept) => ({ ...kept, [asked]: event.target.value }))
              }
              placeholder={
                asked === "list" ? "limit=10&sort=-name&search=acme" : undefined
              }
            />
          </div>
        ) : null}
        {method === "changes" ? (
          <div className="flex min-w-64 flex-1 flex-col gap-1">
            <Label htmlFor="api-since">
              {t`Place (empty: the place of now)`}
            </Label>
            <Input
              id="api-since"
              className="font-mono text-xs"
              value={since}
              onChange={(event) => setSince(event.target.value)}
            />
          </div>
        ) : null}
        {method === "get" || method === "delete" ? (
          <div className="flex min-w-64 flex-1 flex-col gap-1">
            <Label htmlFor="api-record">
              {method === "get" ? t`Row id` : t`Ids, separated by commas`}
            </Label>
            <Input
              id="api-record"
              className="font-mono text-xs"
              value={recordId}
              onChange={(event) => setRecordId(event.target.value)}
            />
          </div>
        ) : null}
        <Button
          onClick={() => void send()}
          disabled={
            busy ||
            ((method === "get" || method === "delete") && !recordId.trim())
          }
        >
          {t`Submit`}
        </Button>
      </div>
      {written ? (
        <div className="flex flex-col gap-1">
          <Label htmlFor="api-body">{bodyLabel[written]}</Label>
          <Textarea
            id="api-body"
            className="min-h-32 font-mono text-xs"
            value={bodies[written]}
            onChange={(event) =>
              setBodies((kept) => ({ ...kept, [written]: event.target.value }))
            }
          />
        </div>
      ) : null}
      <p className="font-mono text-xs break-all text-muted-foreground">
        {request.verb} {request.path}
      </p>
      {answer ? (
        <div className="flex flex-col gap-1" aria-live="polite">
          <p className="text-xs">
            <span
              className={
                answer.status >= 200 && answer.status < 300
                  ? "font-medium text-primary"
                  : "font-medium text-danger"
              }
            >
              {answer.status === 0 ? t`Network failure` : answer.status}
            </span>{" "}
            <span className="text-muted-foreground">
              {t`${{ ms: answer.ms }} ms`}
            </span>
          </p>
          <pre
            data-testid="api-answer"
            tabIndex={0} // NOSONAR: scrollable answer takes the keyboard
            className="max-h-96 overflow-auto rounded-sm bg-foreground/95 p-3 text-xs text-background focus-visible:outline-2 focus-visible:outline-ring"
          >
            {answer.text}
          </pre>
        </div>
      ) : null}
    </RuledSection>
  );
}
