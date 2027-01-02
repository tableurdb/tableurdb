/**
 * Reads an Airtable base through Airtable's Web API, with a personal
 * access token its owner gives: the schema (`schema.bases:read`), then
 * every table's records (`data.records:read`), five requests a second at
 * most, as Airtable allows. Over HTTPS to api.airtable.com only, its
 * certificate verified; the token is never logged nor kept.
 */
import { outboundFetch } from "../outbound/index.js";
import {
  AppError,
  type AirtableRecord,
  type AirtableTable,
  airtableFilesIn,
  MAX_SNAPSHOT_ROWS,
  ceilingOf,
} from "@tableurdb/core";
import { z } from "zod";

const API = "https://api.airtable.com/v0";
/** Airtable allows five requests a second for a base. */
const SPACING_MS = 220;
const TIMEOUT_MS = ceilingOf("timeout.import_call_ms");
/** A page of records or of tables is far smaller than this. */
const ANSWER_MAX_BYTES = ceilingOf("import.call_answer_bytes");
/** After a 429, Airtable asks for 30 seconds. */
const RETRY_MS = 30_000;
const RETRIES = 3;

const fieldSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().max(255),
  type: z.string().max(64),
  description: z.string().max(20_000).optional(),
  options: z.record(z.string(), z.unknown()).optional(),
});

const metaSchema = z.object({
  tables: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        name: z.string().max(255),
        description: z.string().max(20_000).optional(),
        primaryFieldId: z.string().min(1).max(64),
        fields: z.array(fieldSchema).max(500),
        views: z
          .array(
            z.object({
              id: z.string().min(1).max(64),
              name: z.string().max(255),
              type: z.string().max(64),
            }),
          )
          .max(500)
          .default([]),
      }),
    )
    .max(500),
});

const recordSchema = z.object({
  id: z.string().min(1).max(64),
  createdTime: z.string().max(40).optional(),
  fields: z.record(z.string(), z.unknown()),
});

const pageSchema = z.object({
  records: z.array(recordSchema),
  offset: z.string().max(200).optional(),
});

type AirtableBase = {
  tables: AirtableTable[];
  records: Map<string, AirtableRecord[]>;
  /**
   * The addresses of a record's files, by their ids, asked again: those of
   * the first reading stop answering after about two hours.
   */
  fileAddresses: (
    tableId: string,
    recordId: string,
  ) => Promise<Map<string, string>>;
};

type Fetch = typeof fetch;

/** One GET, spaced and retried as Airtable asks, its error named. */
function client(
  token: string,
  fetcher: Fetch,
  wait: (ms: number) => Promise<void>,
) {
  // When the next request may leave: each takes its turn before it waits, so
  // that those asked at the same time leave one after the other.
  let next = 0;
  return async function get(path: string): Promise<unknown> {
    for (let attempt = 0; ; attempt += 1) {
      const now = Date.now();
      const turn = Math.max(now, next);
      next = turn + SPACING_MS;
      if (turn > now) await wait(turn - now);
      let response: Response;
      try {
        response = await fetcher(`${API}${path}`, {
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch {
        throw new AppError("airtable_failed");
      }
      if (response.status === 429 && attempt < RETRIES) {
        await wait(RETRY_MS);
        continue;
      }
      if (response.status === 401 || response.status === 403) {
        throw new AppError("airtable_unauthorized");
      }
      if (response.status === 404)
        throw new AppError("airtable_base_not_found");
      if (!response.ok) {
        throw new AppError("airtable_failed", String(response.status));
      }
      return response.json();
    }
  };
}

/**
 * The base's tables and records. `onProgress` hears each table read, and
 * a base past the snapshot's row limit stops early.
 */
export async function readAirtableBase(
  token: string,
  baseId: string,
  options: {
    onProgress?: (done: number, total: number) => Promise<void>;
    fetcher?: Fetch;
    wait?: (ms: number) => Promise<void>;
  } = {},
): Promise<AirtableBase> {
  const get = client(
    token,
    options.fetcher ??
      outboundFetch({
        allowPrivate: false,
        maxBytes: ANSWER_MAX_BYTES,
        timeoutMs: TIMEOUT_MS,
      }),
    options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
  );
  const meta = metaSchema.parse(await get(`/meta/bases/${baseId}/tables`));
  const tables: AirtableTable[] = meta.tables;
  const records = new Map<string, AirtableRecord[]>();
  let total = 0;
  for (const [index, table] of tables.entries()) {
    const rows: AirtableRecord[] = [];
    let offset: string | undefined;
    do {
      const query = new URLSearchParams({
        pageSize: "100",
        returnFieldsByFieldId: "true",
      });
      if (offset) query.set("offset", offset);
      const page = pageSchema.parse(
        await get(
          `/${baseId}/${encodeURIComponent(table.id)}?${query.toString()}`,
        ),
      );
      rows.push(...page.records);
      total += page.records.length;
      if (total > MAX_SNAPSHOT_ROWS) throw new AppError("too_many_rows");
      offset = page.offset;
    } while (offset);
    records.set(table.id, rows);
    await options.onProgress?.(index + 1, tables.length);
  }
  const fileAddresses: AirtableBase["fileAddresses"] = async (
    tableId,
    recordId,
  ) => {
    const record = recordSchema.parse(
      await get(
        `/${baseId}/${encodeURIComponent(tableId)}/${encodeURIComponent(recordId)}?returnFieldsByFieldId=true`,
      ),
    );
    return new Map(
      Object.values(record.fields)
        .flatMap((value) => airtableFilesIn(value).files)
        .map(({ id, url }) => [id, url]),
    );
  };
  return { tables, records, fileAddresses };
}
