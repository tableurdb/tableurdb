import { describe, expect, it } from "vitest";
import { argumentsOf } from "../../lib/shell.test-helpers";
import type { CatalogColumn, CatalogTable } from "../../lib/types";
import {
  apiBody,
  apiMatching,
  apiMatchingFields,
  apiOffers,
} from "./api-offers";
import { apiSamples, mcpCommands } from "./api-samples";

const ORIGIN = "https://grid.example.org";
const ID = "5f0c1f4e-7a42-4d0e-9a53-0a4b6a4a5c11";
const TABLE = `${ORIGIN}/api/v1/tables/${ID}`;
const TOKEN = "tdb_made-up";
const SAID = ["-H", `Authorization: Bearer ${TOKEN}`];

/** Names a field or an option may have, that a shell reads its own way. */
const NAMES = [
  "À l'étude",
  "'; ran; '",
  "$(ran)",
  "`ran`",
  '"; ran; "',
  "a & b | c > d",
  "!! \\",
];

/** A table whose every word is `name`. */
function named(name: string) {
  const column = (partial: Partial<CatalogColumn>) =>
    ({
      name,
      fieldType: "single_select",
      kind: "text",
      config: { options: [{ name }] },
      access: "write",
      insertable: true,
      isUnique: true,
      relation: null,
      ...partial,
    }) as CatalogColumn;
  const files = column({
    name: `${name} files`,
    fieldType: "attachment",
    isUnique: false,
  });
  const table = {
    id: ID,
    columns: [column({}), files],
    external: null,
  } as unknown as CatalogTable;
  const offers = apiOffers(table, "editor");
  return { table, files, offers };
}

/** What `curl` is given: its address, and the body it sends. */
function given(sample: string, variables: Record<string, string> = {}) {
  const args = argumentsOf(sample, { TABLEURDB_TOKEN: TOKEN, ...variables });
  const body = args.indexOf("-d");
  const ours = (arg: string) =>
    URL.canParse(arg) && new URL(arg).origin === ORIGIN;
  return {
    args,
    address: args.find(ours) ?? "",
    body: body < 0 ? undefined : (JSON.parse(args[body + 1] ?? "") as unknown),
  };
}

describe("apiSamples", () => {
  it.each(NAMES)("sends the words of a table as they are: %s", (name) => {
    const { table, offers, files } = named(name);
    const text = `Some ${name}`;
    const samples = apiSamples({ origin: ORIGIN, table, offers, text });

    const page = given(samples.page);
    expect(page.args).toEqual([...SAID, page.address]);
    expect(new URL(page.address).searchParams.get("sort")).toBe(`-${name}`);
    const summary = new URL(given(samples.summary).address);
    expect(summary.searchParams.get("groupBy")).toBe(name);
    const filtered = given(samples.filtered).args;
    expect(filtered.at(-2)).toBe("--data-urlencode");
    expect(JSON.parse(filtered.at(-1)?.replace("filter=", "") ?? "")).toEqual(
      apiMatching(table.columns).filter,
    );

    const writes = {
      create: ["records", apiBody("create", offers, text)],
      update: ["records", apiBody("update", offers, text)],
      save: ["records/by-key", apiBody("save", offers, text)],
      updateMatching: [
        "records/matching/update",
        {
          ...apiMatching(table.columns),
          fields: apiMatchingFields(offers, text),
        },
      ],
      removeMatching: ["records/matching/delete", apiMatching(table.columns)],
    } as const;
    for (const [sample, [path, body]] of Object.entries(writes)) {
      const call = given(samples[sample as keyof typeof writes]);
      expect(call.address, sample).toBe(`${TABLE}/${path}`);
      expect(call.body, sample).toEqual(body);
    }
    expect(given(samples.comment, { ID: "7" })).toMatchObject({
      address: `${TABLE}/records/7/comments`,
      body: { text },
    });
    expect(JSON.parse(samples.fileWritten(files))).toEqual({
      fields: { [files.name]: ["<attachment key>"] },
    });
  });

  it("lets the shell fill in the ids and the keys an address names", () => {
    const { table, offers } = named("name");
    const samples = apiSamples({ origin: ORIGIN, table, offers, text: "Hi" });
    const shell = { ID: "7", ID1: "8", ID2: "9", NEXT: "n-1", KEY: "k-1" };
    const addresses = {
      changes: `${TABLE}/changes`,
      changesSince: `${TABLE}/changes?since=n-1`,
      remove: `${TABLE}/records?records=8,9`,
      comments: `${TABLE}/records/7/comments`,
      commentFile: `${ORIGIN}/api/attachments?tableId=${ID}&for=comment`,
      file: `${ORIGIN}/api/attachments?tableId=${ID}`,
      fileRead: `${ORIGIN}/api/attachments/k-1`,
    } as const;
    for (const [sample, address] of Object.entries(addresses)) {
      const call = given(samples[sample as keyof typeof addresses], shell);
      expect(call.address, sample).toBe(address);
    }
    // In a body it fills nothing in: what stands there is no variable.
    expect(given(samples.commentWithFile, shell).body).toEqual({
      text: "Hi",
      files: ["<attachment key>"],
    });
    expect(samples.commentWithFile.split("-d ")[1]).not.toContain("$");
  });
});

describe("mcpCommands", () => {
  it("gives the address whole, whatever its host is called", () => {
    const add = ["mcp", "add", "--transport", "http", "tableurdb"];
    for (const host of ["grid.example.org", "$(ran).example.org"]) {
      const endpoint = `https://${host}/mcp`;
      const { signedIn, withToken } = mcpCommands(endpoint);
      expect(argumentsOf(signedIn)).toEqual([...add, endpoint]);
      expect(argumentsOf(withToken)).toEqual([
        ...add,
        endpoint,
        "--header",
        "Authorization: Bearer tdb_…",
      ]);
    }
  });
});
