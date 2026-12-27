/**
 * The tools the MCP server offers a token that may do everything, in the
 * order they are met. The application's page about MCP lists them from
 * here, and the server's test holds what it registers to it.
 */
export const MCP_TOOLS = [
  "list_bases",
  "list_tables",
  "get_openapi",
  "list_records",
  "get_record",
  "summarize_records",
  "list_changes",
  "create_records",
  "update_records",
  "save_records",
  "transition_record",
  "undo_change",
  "delete_records",
] as const;
