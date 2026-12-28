import { McpServer } from "@modelcontextprotocol/server";
import type { Actor, CommentApiDeps } from "../public-api/index.js";
import { registerPublicApiTools } from "./tools.js";

/** What a client gives its model before any tool: where to begin. */
const INSTRUCTIONS =
  "TableurDB holds tables of records, grouped in bases. Start with list_bases, then list_tables: it gives each table's id and its fields, with the name every other tool takes for a field. Read with list_records, which filters, sorts and searches on the server: ask for what is needed rather than every page. For how many or how much, by state, by month or in all, summarize_records computes it over every record. A refusal says what was wrong and what goes there.";

/** A fresh MCP server, with the record tools its caller's token allows. */
export function createTableurDbMcpServer(
  deps: CommentApiDeps,
  actor: Actor,
): McpServer {
  const server = new McpServer(
    { name: "tableurdb", version: "1.0.0" },
    { capabilities: { tools: {} }, instructions: INSTRUCTIONS },
  );
  registerPublicApiTools(server, deps, actor);
  return server;
}
