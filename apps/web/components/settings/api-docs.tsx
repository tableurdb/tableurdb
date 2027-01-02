import { ceilingOf, MCP_TOOLS } from "@tableurdb/core";
import { cn, partHeading, TableScroll, textLink } from "@tableurdb/ui";
import { ExternalLink } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useCatalog } from "../../lib/session";
import type { CatalogColumn } from "../../lib/types";
import { FIELD_LABELS, FieldIcon } from "../fields/field-meta";
import { useLingui } from "@lingui/react/macro";
import { raw } from "../../lib/known-text";
import { sortRows } from "../../lib/sort-rows";
import { CodeSample } from "../shell/code-sample";
import { useColumnSort } from "../sort-header";
import { NotebookPage, PageTabs, RuledSection } from "../shell/notebook-page";
import { ApiConsole } from "./api-console";
import {
  apiBody,
  apiExample,
  apiMatching,
  apiMatchingFields,
  apiOffers,
  apiSummaryQuery,
} from "./api-offers";
import { useChangesRefusal } from "./use-changes-refusal";

type Tab = "guide" | "try" | "mcp";

export function ApiDocs({ baseId }: { baseId: string }) {
  const { t } = useLingui();
  const catalog = useCatalog();
  const base = catalog.data?.find((item) => item.id === baseId);
  const [tableId, setTableId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("guide");
  const fieldSort = useColumnSort<
    "key" | "label" | "type" | "write" | "example"
  >();
  const table =
    base?.tables.find((item) => item.id === tableId) ?? base?.tables[0];
  const changesRefusal = useChangesRefusal(
    table?.external === null ? table.id : null,
  );
  if (!base) return null;
  const origin = window.location.origin;
  const text = t`Some text`;
  const tabs: Array<{ value: Tab; label: string }> = [
    { value: "guide", label: t`Guide` },
    { value: "try", label: t`Try it` },
    { value: "mcp", label: t`MCP (AI)` },
  ];
  const offers = table
    ? apiOffers(table, table.role ?? base.role ?? null)
    : undefined;
  const writable = (column: CatalogColumn) => offers?.writing(column) === "yes";
  const fields = sortRows(
    table?.columns ?? [],
    fieldSort.sort,
    (column, key) => {
      if (key === "key") return column.name;
      if (key === "label") return column.label;
      if (key === "type") return column.fieldType;
      if (key === "write") return writable(column) ? 1 : 0;
      const sample = apiExample(column, text);
      if (
        sample === null ||
        sample === undefined ||
        typeof sample === "string" ||
        typeof sample === "number" ||
        typeof sample === "boolean"
      ) {
        return sample === null || sample === undefined ? "" : String(sample);
      }
      return JSON.stringify(sample);
    },
    (column) => column.name,
  );
  const files = table?.columns.filter(
    (column) => column.fieldType === "attachment",
  );
  const filled = files?.find(writable);
  const call = `curl -H "Authorization: Bearer $TABLEURDB_TOKEN"`;
  const writes =
    offers !== undefined &&
    (offers.added.length > 0 || offers.changed.length > 0 || offers.removes);
  /** A call that sends a body, to the rows of the table. */
  const sent = (verb: string, path: string, body: unknown) =>
    `curl -X ${verb} -H "Authorization: Bearer $TABLEURDB_TOKEN" -H "Content-Type: application/json" \\\n  "${origin}/api/v1/tables/${table?.id ?? ""}/${path}" \\\n  -d '${JSON.stringify(body)}'`;
  return (
    <NotebookPage
      width="wide"
      title={t`${{ name: base.name }} API`}
      description={
        <>
          {t`REST at ${{ url: `${origin}/api/v1` }}. Authenticate with a token: Authorization: Bearer tdb_…`}{" "}
          <Link to="/settings" hash="api-tokens" className={textLink()}>
            {t`Create a token`}
          </Link>
        </>
      }
      action={
        <a
          className={textLink(
            "inline-flex shrink-0 items-center gap-1 text-sm",
          )}
          href={`/api/v1/bases/${baseId}/openapi.json`}
          target="_blank"
          rel="noopener noreferrer"
        >
          OpenAPI 3.1 <ExternalLink className="h-3.5 w-3.5" aria-hidden />
        </a>
      }
    >
      <PageTabs tabs={tabs} value={tab} onChange={setTab} panelId="api-panel" />
      <div
        role="tabpanel"
        id="api-panel"
        aria-labelledby={`api-panel-tab-${tab}`}
      >
        {base.tables.length === 0 && tab !== "mcp" ? (
          <p className="mt-4 text-sm text-muted-foreground">
            {t`This base has no table: the API has nothing to read yet.`}
          </p>
        ) : null}
        {tab === "mcp" ? <McpGuide origin={origin} /> : null}
        {tab !== "mcp" && table ? (
          <RuledSection title={t`Table`}>
            <div className="flex flex-wrap gap-1">
              {base.tables.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={item.id === table.id}
                  onClick={() => setTableId(item.id)}
                  className={cn(
                    "rounded-full border px-2.5 py-0.5 text-sm",
                    item.id === table.id
                      ? "border-primary bg-accent text-accent-foreground"
                      : "border-border hover:bg-muted",
                  )}
                >
                  {item.name}
                </button>
              ))}
            </div>
          </RuledSection>
        ) : null}
        {tab === "try" && table && offers ? (
          <ApiConsole
            key={table.id}
            tableId={table.id}
            offers={
              changesRefusal ? { ...offers, tellsChanges: false } : offers
            }
            text={text}
            summary={apiSummaryQuery(table.columns)}
          />
        ) : null}
        {tab === "guide" && table && offers ? (
          <>
            <RuledSection title={t`${{ name: table.name }} fields`}>
              <TableScroll label={t`${{ name: table.name }} fields`}>
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-muted-foreground">
                    <tr>
                      {fieldSort.header("key", t`Key`, "pl-0")}
                      {fieldSort.header("label", t`Label`)}
                      {fieldSort.header("type", t`Type`)}
                      {fieldSort.header("write", t`Write`)}
                      {fieldSort.header("example", t`Example`)}
                    </tr>
                  </thead>
                  <tbody>
                    {fields.map((column) => (
                      <tr
                        key={column.name}
                        className="border-t border-rule align-middle [&>td]:px-2 [&>td]:py-1.5 [&>td:first-child]:pl-0"
                      >
                        <td className="font-mono text-xs whitespace-nowrap">
                          {column.name}
                        </td>
                        <td>{column.label}</td>
                        <td className="whitespace-nowrap">
                          <span className="inline-flex items-center gap-1">
                            <FieldIcon fieldType={column.fieldType} />
                            {t(
                              FIELD_LABELS[column.fieldType] ??
                                raw(column.fieldType),
                            )}
                          </span>
                        </td>
                        <td className="whitespace-nowrap">
                          {writable(column)
                            ? t`Yes`
                            : offers.writing(column) === "computed"
                              ? t`Computed`
                              : t`Read only`}
                        </td>
                        <td className="font-mono text-xs whitespace-nowrap">
                          {writable(column)
                            ? JSON.stringify(apiExample(column, text))
                            : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            </RuledSection>
            <RuledSection
              title={t`Read rows`}
              description={t`Parameters: limit (1000 at most), after, offset, view, sort (list, - for descending), fields, search, fieldKey=label, filter (JSON tree). To read every row, send back the next of each page as after, until it is null: without a sort or groupBy, none is missed when others are deleted meanwhile. With groupBy, written as below, and perGroup, only the first rows of each group, in the order of sort: the last order of every client. A filter too long for an address goes in a body, with the same parameters: POST to records/query.`}
            >
              <CodeSample
                text={`curl -H "Authorization: Bearer $TABLEURDB_TOKEN" \\\n  "${origin}/api/v1/tables/${table.id}/records?limit=50&sort=-${table.columns[0]?.name ?? "id"}"`}
              />
              <CodeSample
                text={`curl -G -H "Authorization: Bearer $TABLEURDB_TOKEN" "${origin}/api/v1/tables/${table.id}/records" \\\n  --data-urlencode 'filter={"conjunction":"and","conditions":[{"column":"${table.columns[0]?.name ?? "id"}","op":"is_not_empty"}]}'`}
              />
            </RuledSection>
            <RuledSection
              title={t`Count and add up rows`}
              description={t`The figures of every row that matches, computed by the database: no need to read them all. groupBy takes one or two fields, a date's with day, week, month, quarter or year after a colon; measures, up to ten figures: count_all, or sum, avg, min, max… of a field; sort, one of either. view, filter and search choose the rows, as they do to read them.`}
            >
              <CodeSample
                text={`${call} \\\n  "${origin}/api/v1/tables/${table.id}/summary?${apiSummaryQuery(table.columns)}"`}
              />
            </RuledSection>
            {offers.tellsChanges ? (
              <RuledSection
                title={t`Keep a copy in step`}
                description={
                  changesRefusal ??
                  t`Ask once without since for the place of now, read every row, then send back the next of each answer as since: you are given the rows added or changed, as they are now, and the ids of those gone. Ask again at once while more is true. What changed while your program was down is told when it asks again. Not told to a token that reads some rows only; 410 changes_lost means the copy starts again from every row.`
                }
              >
                {changesRefusal ? null : (
                  <>
                    <CodeSample
                      text={`${call} \\\n  "${origin}/api/v1/tables/${table.id}/changes"`}
                    />
                    <CodeSample
                      text={`${call} \\\n  "${origin}/api/v1/tables/${table.id}/changes?since=$NEXT"`}
                    />
                  </>
                )}
              </RuledSection>
            ) : null}
            <RuledSection
              title={t`Write rows`}
              description={
                writes
                  ? t`100 rows per call. X-Reason header for fields that require a reason. Idempotency-Key header, a name you choose, for a creation: sent again under it when no answer came back, it adds nothing and answers the same rows.`
                  : t`You write no row of this table, and a token has your rights: it reads it only.`
              }
            >
              {offers.added.length > 0 ? (
                <CodeSample
                  text={sent(
                    "POST",
                    "records",
                    apiBody("create", offers, text),
                  )}
                />
              ) : null}
              {offers.changed.length > 0 ? (
                <CodeSample
                  text={sent(
                    "PATCH",
                    "records",
                    apiBody("update", offers, text),
                  )}
                />
              ) : null}
              {offers.removes ? (
                <CodeSample
                  text={`${call} -X DELETE \\\n  "${origin}/api/v1/tables/${table.id}/records?records=$ID1,$ID2"`}
                />
              ) : null}
              {offers.key ? (
                <>
                  <p className="text-sm text-muted-foreground">
                    {t`To keep a table in step with another system, POST to records/by-key and name in key a field of unique values: the row that holds each value is changed, and one is created where none does. Every row is written, or none is.`}
                  </p>
                  <CodeSample
                    text={sent(
                      "POST",
                      "records/by-key",
                      apiBody("save", offers, text),
                    )}
                  />
                </>
              ) : null}
              {offers.changed.length > 0 || offers.removes ? (
                <p className="text-sm text-muted-foreground">
                  {t`To write every row a filter matches, ${{ limit: ceilingOf("api.matching_records") }} at most, POST to records/matching/update or records/matching/delete, with view, filter or search and, in expected, how many rows you counted. When another number matches, nothing is written: 409 matches_differ says how many do.`}
                </p>
              ) : null}
              {offers.changed.length > 0 ? (
                <CodeSample
                  text={sent("POST", "records/matching/update", {
                    ...apiMatching(table.columns),
                    fields: apiMatchingFields(offers, text),
                  })}
                />
              ) : null}
              {offers.removes ? (
                <CodeSample
                  text={sent(
                    "POST",
                    "records/matching/delete",
                    apiMatching(table.columns),
                  )}
                />
              ) : null}
            </RuledSection>
            <RuledSection
              title={t`Comments`}
              description={
                offers.comments
                  ? t`What is said of a row, 500 comments at most. A new one is in your name: replyTo answers a thread, field speaks of one field, and @[Ada](account id) in its text tells that person. POST to comments/<id>/resolve resolves a thread.`
                  : t`What is said of a row, 500 comments at most.`
              }
            >
              <CodeSample
                text={`${call} \\\n  "${origin}/api/v1/tables/${table.id}/records/$ID/comments"`}
              />
              {offers.comments ? (
                <>
                  <CodeSample
                    text={sent("POST", "records/$ID/comments", { text })}
                  />
                  <p className="text-sm text-muted-foreground">
                    {t`A comment may carry files: each is sent first, for=comment in its address, and the key it is answered goes in files.`}
                  </p>
                  <CodeSample
                    text={`${call} -F "file=@photo.jpg" \\\n  "${origin}/api/attachments?tableId=${table.id}&for=comment"`}
                  />
                  <CodeSample
                    text={sent("POST", "records/$ID/comments", {
                      text,
                      files: ["$KEY"],
                    })}
                  />
                </>
              ) : null}
            </RuledSection>
            {files?.length ? (
              <RuledSection
                title={t`Files`}
                description={
                  filled
                    ? t`A file is sent first. The answer gives its key, which a write puts in a field of files. A row read gives the key of each of its files.`
                    : t`A row read gives the key of each of its files, which reads the file.`
                }
              >
                {filled ? (
                  <>
                    <CodeSample
                      text={`${call} -F "file=@photo.jpg" \\\n  "${origin}/api/attachments?tableId=${table.id}"`}
                    />
                    <CodeSample
                      text={JSON.stringify({
                        fields: { [filled.name]: ["$KEY"] },
                      })}
                    />
                  </>
                ) : null}
                <CodeSample
                  text={`${call} -o photo.jpg \\\n  "${origin}/api/attachments/$KEY"`}
                />
              </RuledSection>
            ) : null}
          </>
        ) : null}
      </div>
    </NotebookPage>
  );
}

/** How to connect an AI the operator runs: the endpoint, its clients. */
function McpGuide({ origin }: { origin: string }) {
  const { t } = useLingui();
  const endpoint = `${origin}/mcp`;
  return (
    <RuledSection title={t`Connect an AI (MCP)`}>
      <p className="text-sm text-muted-foreground">
        {t`TableurDB embeds no model: the AI you run (Claude, Cursor, Ollama with an MCP client…) connects to the instance's MCP server. It reads and writes rows with the token's rights, never more than yours; no administration, no schema. A read-only token offers it reading only. A token that writes deletes rows only when Allow deleting rows is ticked.`}
      </p>
      <h3 className={partHeading()}>{t`Without a token`}</h3>
      <p className="text-xs text-muted-foreground">
        {t`An assistant that signs you in by itself takes the address alone: it opens this instance, where you choose the bases it reaches. An administrator first allows its host, under Administration, Applications.`}
      </p>
      <CodeSample
        text={`claude mcp add --transport http tableurdb ${endpoint}`}
      />
      <h3 className={partHeading()}>{t`Address (Streamable HTTP)`}</h3>
      <CodeSample text={`${endpoint}\nAuthorization: Bearer tdb_…`} />
      <h3 className={partHeading()}>Claude Code</h3>
      <CodeSample
        text={`claude mcp add --transport http tableurdb ${endpoint} \\\n  --header "Authorization: Bearer tdb_…"`}
      />
      <h3
        className={partHeading()}
      >{t`Cursor, and other clients that take an address`}</h3>
      <CodeSample
        text={JSON.stringify(
          {
            mcpServers: {
              tableurdb: {
                url: endpoint,
                headers: { Authorization: "Bearer tdb_…" },
              },
            },
          },
          null,
          2,
        )}
      />
      <h3
        className={partHeading()}
      >{t`Claude Desktop, and other clients that start a program`}</h3>
      <p className="text-xs text-muted-foreground">
        {t`Their file takes no address: mcp-remote, which needs Node.js, connects them to this instance.`}
      </p>
      <CodeSample
        text={JSON.stringify(
          {
            mcpServers: {
              tableurdb: {
                command: "npx",
                // The header comes from the environment: some clients cut an
                // argument at its spaces.
                args: [
                  "-y",
                  "mcp-remote",
                  endpoint,
                  "--header",
                  "Authorization:${AUTHORIZATION}",
                ],
                env: { AUTHORIZATION: "Bearer tdb_…" },
              },
            },
          },
          null,
          2,
        )}
      />
      <p className="text-xs text-muted-foreground">
        {t`If the instance uses its own certificate authority, tell the client about it: download it, then start the client with NODE_EXTRA_CA_CERTS pointing at that file.`}{" "}
        <a className={textLink()} href="/tls/authority.crt">
          authority.crt
        </a>
      </p>
      <p className="text-xs text-muted-foreground">
        {t`Tools: ${{ tools: MCP_TOOLS.join(", ") }}.`}
      </p>
    </RuledSection>
  );
}
