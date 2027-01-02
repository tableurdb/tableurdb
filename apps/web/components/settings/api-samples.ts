/** The commands the page of the API gives to copy, written for a shell. */
import { apiValueExample } from "@tableurdb/core";
import { shellQuoted } from "../../lib/shell-quoted";
import type { CatalogColumn, CatalogTable } from "../../lib/types";
import {
  apiBody,
  apiExample,
  apiMatching,
  apiMatchingFields,
  type ApiOffers,
  apiSummaryQuery,
} from "./api-offers";

const CALL = `curl -H "Authorization: Bearer $TABLEURDB_TOKEN"`;

/** A table's calls, with its own fields: `text` in the reader's language. */
export function apiSamples(input: {
  origin: string;
  table: Pick<CatalogTable, "id" | "columns">;
  offers: ApiOffers;
  text: string;
}) {
  const { origin, offers, text } = input;
  const { id, columns } = input.table;
  const rows = `${origin}/api/v1/tables/${id}`;
  const files = `${origin}/api/attachments`;
  const first = columns[0]?.name ?? "id";
  /** An address with something for the shell to fill in, and no field's name. */
  const filledIn = (address: string) => `"${address}"`;
  const read = (address: string) => `${CALL} \\\n  ${address}`;
  const send = (verb: string, address: string, body: unknown) =>
    `curl -X ${verb} -H "Authorization: Bearer $TABLEURDB_TOKEN" -H "Content-Type: application/json" \\\n  ${address} \\\n  -d ${shellQuoted(JSON.stringify(body))}`;
  const sent = (verb: string, path: string, body: unknown) =>
    send(verb, shellQuoted(`${rows}/${path}`), body);
  const sendFile = (query: string) =>
    `${CALL} -F "file=@photo.jpg" \\\n  ${shellQuoted(`${files}?${query}`)}`;
  const comments = filledIn(`${rows}/records/$ID/comments`);
  const filter = JSON.stringify(apiMatching(columns).filter);
  return {
    page: read(
      shellQuoted(
        `${rows}/records?limit=50&sort=-${encodeURIComponent(first)}`,
      ),
    ),
    filtered: `curl -G -H "Authorization: Bearer $TABLEURDB_TOKEN" ${shellQuoted(`${rows}/records`)} \\\n  --data-urlencode ${shellQuoted(`filter=${filter}`)}`,
    summary: read(shellQuoted(`${rows}/summary?${apiSummaryQuery(columns)}`)),
    changes: read(shellQuoted(`${rows}/changes`)),
    changesSince: read(filledIn(`${rows}/changes?since=$NEXT`)),
    create: sent("POST", "records", apiBody("create", offers, text)),
    update: sent("PATCH", "records", apiBody("update", offers, text)),
    remove: `${CALL} -X DELETE \\\n  ${filledIn(`${rows}/records?records=$ID1,$ID2`)}`,
    save: sent("POST", "records/by-key", apiBody("save", offers, text)),
    updateMatching: sent("POST", "records/matching/update", {
      ...apiMatching(columns),
      fields: apiMatchingFields(offers, text),
    }),
    removeMatching: sent(
      "POST",
      "records/matching/delete",
      apiMatching(columns),
    ),
    comments: read(comments),
    comment: send("POST", comments, { text }),
    commentFile: sendFile(`tableId=${id}&for=comment`),
    // The key is a value of the body, which the shell fills nothing in.
    commentWithFile: send("POST", comments, {
      text,
      files: apiValueExample({ fieldType: "attachment", kind: "files" }, text),
    }),
    file: sendFile(`tableId=${id}`),
    /** The fields of a write that puts a file in `column`. */
    fileWritten: (column: CatalogColumn) =>
      JSON.stringify({ fields: { [column.name]: apiExample(column, text) } }),
    fileRead: `${CALL} -o photo.jpg \\\n  ${filledIn(`${files}/$KEY`)}`,
  };
}

/** How Claude Code is told of the instance: signed in there, or by a token. */
export function mcpCommands(endpoint: string) {
  const add = `claude mcp add --transport http tableurdb ${shellQuoted(endpoint)}`;
  return {
    signedIn: add,
    withToken: `${add} \\\n  --header "Authorization: Bearer tdb_…"`,
  };
}
