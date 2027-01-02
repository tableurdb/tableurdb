import { z } from "zod";

/**
 * Every ceiling the product keeps or shows, declared once (ADR 0132): what
 * it counts, how much by default, over what (an instance, an account, a
 * client's address…), whether it refuses or only says what it left out,
 * and where its value is set today. The code reads its ceilings from here;
 * a family of limits moves from the code to Administration, with its bounds
 * and its counters, one change at a time.
 */

/** What a limit counts. */
export type LimitUnit =
  | "requests per minute"
  | "runs per minute"
  | "minutes"
  | "hours"
  | "days"
  | "rows"
  | "bytes"
  | "jobs"
  | "sockets"
  | "channels"
  | "groups"
  | "actions"
  | "characters"
  | "secrets"
  | "milliseconds"
  | "seconds"
  | "attempts"
  | "items"
  | "levels"
  | "accounts"
  | "bases"
  | "mebibytes";

/** Over what a limit is counted. */
export type LimitScope =
  | "instance"
  | "account"
  | "address"
  | "automation"
  | "socket"
  | "request"
  | "view"
  | "channel"
  | "session"
  | "link"
  | "file"
  | "cell"
  | "table"
  | "base";

/**
 * A limit that refuses (or makes wait) what goes past it, or a ceiling a
 * screen keeps to and says so, still working.
 */
export type LimitKind = "enforce" | "display";

/**
 * Where the value is set today: fixed by the code, by what an exchange is
 * (`protocol`: a link's, a code's, a challenge's life, never changed), by
 * the operator's environment, or in Administration (the security policy, the instance's
 * settings, or "Limits and usage" itself). A limit set in "Limits and
 * usage" that the environment may fix names its variable (`fixedBy`): set
 * there, it wins (ADR 0083).
 */
export type LimitSetBy =
  "code" | "environment" | "security" | "settings" | "limits" | "protocol";

export type LimitEntry = {
  unit: LimitUnit;
  /** The value shipped, or the default an environment or a setting overrides. */
  value: number;
  scope: LimitScope;
  kind: LimitKind;
  setBy: LimitSetBy;
  /**
   * The least and the most an administrator may set, for a limit set in
   * Administration ("Limits and usage", `setBy: "limits"`, or Settings and
   * Security): the floor still protects the instance, the top still
   * protects the database.
   */
  bounds?: readonly [number, number];
  /** The environment's variable that fixes it over Administration, when set. */
  fixedBy?: "IMPORT_MAX_ROWS" | "EXPORT_MAX_ROWS";
};

const MIB = 1024 * 1024;

function enforce(
  unit: LimitUnit,
  value: number,
  scope: LimitScope,
  setBy: LimitSetBy = "code",
): LimitEntry {
  return { unit, value, scope, kind: "enforce", setBy };
}

/** A limit an administrator sets in "Limits and usage", between its bounds. */
type SettableEntry = LimitEntry & {
  setBy: "limits";
  bounds: readonly [number, number];
};

/** A limit an administrator may set, between its floor and its top. */
function settable(
  unit: LimitUnit,
  value: number,
  scope: LimitScope,
  floor: number,
  top: number,
): SettableEntry {
  return {
    unit,
    value,
    scope,
    kind: "enforce",
    setBy: "limits",
    bounds: [floor, top],
  };
}

/** A rate of requests a client's address may send, between its bounds. */
function rate(value: number, floor: number, top: number): SettableEntry {
  return settable("requests per minute", value, "address", floor, top);
}

/** A limit set in Settings or Security, between its bounds. */
function kept(
  value: number,
  floor: number,
  top: number,
  setBy: "settings" | "security",
): LimitEntry & { bounds: readonly [number, number] } {
  return {
    unit: "days",
    value,
    scope: "instance",
    kind: "enforce",
    setBy,
    bounds: [floor, top],
  };
}

/**
 * The rows one file brings in, or one job writes out, at most: set in
 * "Limits and usage" unless the environment fixes it.
 */
function rows(fixedBy: "IMPORT_MAX_ROWS" | "EXPORT_MAX_ROWS"): SettableEntry {
  return {
    ...settable("rows", 1_000_000, "instance", 100_000, 10_000_000),
    fixedBy,
  };
}

function display(unit: LimitUnit, value: number): LimitEntry {
  return { unit, value, scope: "view", kind: "display", setBy: "code" };
}

/** A limit the code keeps, or a protocol's fixed duration. */
function fixed(
  unit: LimitUnit,
  value: number,
  scope: LimitScope,
  setBy: "code" | "protocol" = "code",
  kind: LimitKind = "enforce",
): LimitEntry {
  return { unit, value, scope, kind, setBy };
}

export const LIMITS = {
  // Requests a client's address may send a minute, by kind (ADR 0009).
  // Set in Administration, between the bounds ADR 0132 records.
  "rate.auth": rate(20, 5, 120),
  "rate.oauth": rate(120, 30, 1_200),
  "rate.sign_on": rate(300, 60, 3_000),
  "rate.share": rate(240, 60, 3_000),
  "rate.form_answer": rate(60, 5, 1_200),
  "rate.api": rate(600, 60, 6_000),
  "rate.upload": rate(120, 30, 1_200),
  "rate.form_upload": rate(30, 5, 300),
  "rate.report": rate(30, 5, 300),
  "rate.app": rate(3_000, 300, 30_000),
  // Jobs, sockets, an automation's pace.
  // Set in Administration, between the bounds ADR 0132 records.
  "jobs.active_per_account": settable("jobs", 5, "account", 1, 50),
  "jobs.retention_days": settable("days", 7, "instance", 1, 90),
  "export.file_hours": settable("hours", 24, "instance", 1, 168),
  "sockets.per_account": settable("sockets", 64, "account", 4, 256),
  "sockets.channels_per_socket": enforce("channels", 128, "socket"),
  "automation.runs_per_minute": settable(
    "runs per minute",
    300,
    "automation",
    30,
    3_000,
  ),
  "automation.max_delay_minutes": settable(
    "minutes",
    24 * 60,
    "automation",
    60,
    7 * 24 * 60,
  ),
  // What files a base and an account may hold, 0 for no quota (ADR 0136).
  // Set in Administration, up to a tebibyte.
  // In MiB, as an administrator writes a quota; 0 is none (ADR 0136).
  "storage.base_mib": settable("mebibytes", 0, "base", 0, 1024 * 1024),
  "storage.account_mib": settable("mebibytes", 0, "account", 0, 1024 * 1024),
  // Imports, exports, copies.
  "import.max_rows": rows("IMPORT_MAX_ROWS"),
  "export.max_rows": rows("EXPORT_MAX_ROWS"),
  "copy.max_rows": enforce("rows", 100_000, "request"),
  "import.text_bytes": enforce("bytes", 256 * MIB, "request"),
  "import.xlsx_bytes": enforce("bytes", 64 * MIB, "request"),
  "import.json_bytes": enforce("bytes", 20 * MIB, "request"),
  "attachment.max_bytes": enforce("bytes", 20 * MIB, "instance", "settings"),
  // Reads, and what a screen keeps to.
  "read.rows_per_page": enforce("rows", 1_000, "request"),
  // Rows the command palette finds in one search, and how many tables that
  // one request reads. Each table is asked for a few rows.
  "find.hits": enforce("rows", 20, "request"),
  "read.groups": enforce("groups", 2_000, "request"),
  "view.groups": enforce("groups", 5, "view"),
  // What a table made here holds, and so what a rule on its fields names, a
  // row written to it sets, and a snapshot of it carries.
  "table.fields": fixed("items", 500, "table"),
  // The indexes a table's sorted views read by (ADR 0195): each is one
  // more to write at every change of a row.
  "view.sort_indexes": fixed("items", 8, "table"),
  "display.list_rows": display("rows", 5_000),
  "display.map_places": display("rows", 5_000),
  "display.calendar_rows": display("rows", 1_000),
  // What is kept, and for how long.
  "retention.notifications_read_days": enforce("days", 90, "instance"),
  "retention.notifications_unread_days": enforce("days", 180, "instance"),
  "retention.automation_runs_days": enforce("days", 30, "instance"),
  "retention.deliveries_days": enforce("days", 30, "instance"),
  "retention.digest_days": enforce("days", 30, "instance"),
  // In the visitor's own browser (ADR 0256): in their tab, or on their device
  // for a form that says so.
  "retention.form_draft_tab_minutes": fixed("minutes", 30, "view"),
  "retention.form_draft_days": fixed("days", 7, "view"),
  "retention.failed_tasks_days": enforce("days", 30, "instance"),
  "retention.source_load_days": enforce("days", 30, "instance"),
  // Set in Settings and Security, between their bounds.
  "retention.trash_days": kept(30, 7, 365, "settings"),
  "retention.restore_point_days": kept(30, 1, 365, "settings"),
  "retention.sign_in_days": kept(365, 180, 365, "security"),
  // An automation's shape.
  "automation.max_actions": enforce("actions", 20, "automation"),
  "automation.max_nested_actions": enforce("actions", 10, "automation"),
  "automation.max_loop_rows": enforce("rows", 100, "automation"),
  "automation.max_script_chars": enforce("characters", 20_000, "automation"),
  "automation.max_secrets": enforce("secrets", 10, "automation"),
  "call.headers": enforce("items", 10, "request"),
  // More of the work in the background and live connections.
  "alerts.reminder_hours": fixed("hours", 24, "instance"),
  "sockets.message_chars": fixed("characters", 16_384, "socket"),
  "sockets.buffered_bytes": fixed("bytes", 1_048_576, "socket"),
  "sockets.queued_messages": fixed("items", 256, "socket"),
  "sockets.early_messages": fixed("items", 64, "socket"),
  // What one connection may carry over HTTP/2 (ADR 0196).
  "connections.requests_at_once": fixed("items", 100, "socket"),
  // More of files, imports and snapshots.
  "export.account_list_rows": fixed("rows", 10_000, "account"),
  "import.errors_listed": fixed("items", 200, "view", "code", "display"),
  "import.refused_kept": fixed("items", 10_000, "view", "code", "display"),
  "import.options_added": fixed("items", 200, "request"),
  "logo.bytes": fixed("bytes", 262_144, "instance"),
  "snapshot.link_pairs": fixed("items", 5000, "request"),
  "snapshot.rows": fixed("rows", 100_000, "file"),
  "snapshot.line_bytes": fixed("bytes", 4_194_304, "file"),
  "snapshot.tables": fixed("items", 100, "file"),
  "snapshot.views": fixed("items", 1_000, "table"),
  // What a new row may start from (ADR 0228): each is a line of a menu.
  "table.row_templates": fixed("items", 50, "table"),
  "snapshot.links": fixed("items", 5_000, "file"),
  "snapshot.folders": fixed("items", 500, "file"),
  "snapshot.bytes": fixed("bytes", 41_943_040, "file"),
  "snapshot.archive_bytes": fixed("bytes", 2_147_483_648, "file"),
  // What an archive's entries hold once inflated, together: sixteen times
  // the archive, where rows deflate some five to twelve times, and some
  // minute of inflating at most for its upload's check.
  "snapshot.inflated_bytes": fixed("bytes", 34_359_738_368, "file"),
  "snapshot.files": fixed("items", 50_000, "file"),
  "snapshot.comments": fixed("items", 1_000_000, "file"),
  "snapshot.dashboards": fixed("items", 500, "file"),
  "snapshot.widgets": fixed("items", 500, "file"),
  "snapshot.groups": fixed("items", 1000, "file"),
  "attachment.max_bytes_top": fixed("bytes", 524_288_000, "instance"),
  // More of what a page reads and shows.
  "widget.rows": fixed("rows", 20, "view", "code", "display"),
  "comments.listed": fixed("items", 500, "request"),
  "comments.people_told": fixed("items", 100, "request"),
  // Files one comment carries (ADR 0272).
  "comments.files": fixed("items", 10, "request"),
  // People who follow what is said of one row (ADR 0257).
  "row.followers": fixed("items", 100, "table"),
  // Changes proposed to a row (ADR 0237): those that wait, and those shown.
  "row.proposals_open": fixed("items", 20, "table"),
  "proposals.listed": fixed("items", 100, "request"),
  "proposal.people_told": fixed("items", 100, "request"),
  // Extensions (ADR 0240): those installed, one file, the rows given.
  "extensions.installed": fixed("items", 50, "instance"),
  "extension.file_bytes": fixed("bytes", 5_242_880, "instance"),
  "extension.rows": fixed("rows", 500, "view", "code", "display"),
  "extension.options": fixed("items", 12, "instance"),
  "extension.option_chars": fixed("characters", 200, "request"),
  "chart.series": fixed("items", 8, "view", "code", "display"),
  "chart.categories": fixed("items", 40, "view", "code", "display"),
  // Its dates, those without a row put back among the others: a year of days.
  "chart.dates": fixed("items", 366, "view", "code", "display"),
  "api.records_per_call": fixed("rows", 100, "request"),
  // What one call changes or deletes by a filter (ADR 0277): a read's most.
  "api.matching_records": fixed("rows", 1_000, "request"),
  "request.input_depth": fixed("levels", 128, "request"),
  "read.offset": fixed("rows", 10_000_000, "request"),
  "chart.histogram_bins": fixed("items", 40, "view", "code", "display"),
  "pivot.columns": fixed("items", 50, "view", "code", "display"),
  // The filters a whole dashboard shares (ADR 0253).
  "dashboard.filters": fixed("items", 10, "view"),
  "dashboard.filter_values": fixed("items", 100, "request"),
  // The text a widget holds (ADR 0297).
  "widget.text_chars": fixed("characters", 5_000, "view"),
  "summary.figures": fixed("items", 10, "request"),
  "print.rows": fixed("rows", 5000, "view"),
  "display.table_activity": fixed("items", 8, "view", "code", "display"),
  "display.history_events": fixed("items", 200, "view", "code", "display"),
  // What a cell, a formula, a filter and a view hold.
  "formula.lookup_hops": fixed("levels", 15, "request"),
  "conversion.options_added": fixed("items", 200, "request"),
  "grid.series_rows": fixed("rows", 1000, "request"),
  "grid.range_rows": fixed("rows", 10_000, "request"),
  "cell.place_chars": fixed("characters", 64, "cell"),
  "account.attribute_values": fixed("items", 20, "account"),
  "field.mask_chars": fixed("characters", 100, "cell"),
  "cell.list_items": fixed("items", 100, "cell"),
  "cell.files": fixed("items", 20, "cell"),
  "filter.depth": fixed("levels", 5, "view"),
  "filter.conditions": fixed("items", 100, "view"),
  "filter.listed_values": fixed("items", 100, "view"),
  "filter.days": fixed("days", 36_500, "view"),
  // A group's key in the address that asks for its rows: past it, no link.
  "read.group_key_chars": fixed("characters", 1_000, "request"),
  "formula.nodes": fixed("items", 500, "request"),
  "formula.depth": fixed("levels", 40, "request"),
  "formula.source_chars": fixed("characters", 4000, "request"),
  "formula.text_chars": fixed("characters", 256_000, "request"),
  "formula.repeat_chars": fixed("characters", 10_000, "cell"),
  "formula.sql_chars": fixed("characters", 1_000_000, "request"),
  "formula.json_path_steps": fixed("items", 32, "request"),
  "formula.computed_chars": fixed("characters", 100_000, "cell"),
  "cell.json_chars": fixed("characters", 20_000, "cell"),
  "cell.json_depth": fixed("levels", 100, "cell"),
  "comments.mentions": fixed("items", 20, "request"),
  "write.rows_per_call": fixed("rows", 500, "request"),
  "write.links_per_cell": fixed("items", 500, "cell"),
  "trail.links_listed": fixed("items", 100, "cell"),
  "view.sorts": fixed("items", 10, "view"),
  "view.frozen_fields": fixed("items", 10, "view"),
  "view.format_rules": fixed("items", 20, "view"),
  "view.kanban_columns": fixed("items", 200, "view"),
  "view.form_answers": fixed("items", 10_000, "view"),
  "view.form_sections": fixed("items", 50, "view"),
  "view.form_endings": fixed("items", 20, "view"),
  "view.form_correction_days": fixed("days", 7, "view"),
  // Signing in, codes and links; a protocol's durations never change.
  "auth.second_factor_attempts": fixed("attempts", 5, "session"),
  "auth.email_code_attempts": fixed("attempts", 5, "session"),
  "auth.email_codes_per_hour": fixed("items", 5, "account"),
  "auth.pending_sign_ups": fixed("items", 3, "address"),
  "auth.reset_links_per_hour": fixed("items", 3, "account"),
  "auth.waiting_guesses": fixed("items", 4, "account"),
  "link.password_attempts": fixed("attempts", 10, "link"),
  "link.lock_minutes": fixed("minutes", 15, "link"),
  "protocol.second_factor_ms": fixed(
    "milliseconds",
    300_000,
    "session",
    "protocol",
  ),
  "protocol.email_code_ms": fixed(
    "milliseconds",
    600_000,
    "session",
    "protocol",
  ),
  "protocol.email_code_gap_ms": fixed(
    "milliseconds",
    60_000,
    "account",
    "protocol",
  ),
  "protocol.sign_on_state_ms": fixed(
    "milliseconds",
    600_000,
    "session",
    "protocol",
  ),
  "protocol.provider_discovery_ms": fixed(
    "milliseconds",
    3_600_000,
    "instance",
    "protocol",
  ),
  "protocol.erase_sign_in_ms": fixed(
    "milliseconds",
    600_000,
    "session",
    "protocol",
  ),
  "protocol.signature_sign_in_ms": fixed(
    "milliseconds",
    600_000,
    "session",
    "protocol",
  ),
  "protocol.install_token_ms": fixed(
    "milliseconds",
    3_600_000,
    "instance",
    "protocol",
  ),
  "protocol.reset_link_ms": fixed(
    "milliseconds",
    3_600_000,
    "account",
    "protocol",
  ),
  "protocol.admin_reset_link_ms": fixed(
    "milliseconds",
    86_400_000,
    "account",
    "protocol",
  ),
  "protocol.account_link_ms": fixed(
    "milliseconds",
    604_800_000,
    "account",
    "protocol",
  ),
  "protocol.saml_request_ms": fixed(
    "milliseconds",
    600_000,
    "session",
    "protocol",
  ),
  "protocol.sign_up_link_ms": fixed(
    "milliseconds",
    86_400_000,
    "address",
    "protocol",
  ),
  "protocol.proof_ms": fixed("milliseconds", 300_000, "session", "protocol"),
  "protocol.token_days": fixed("days", 30, "account", "protocol"),
  "protocol.totp_step_ms": fixed("milliseconds", 30_000, "session", "protocol"),
  "protocol.passkey_ms": fixed("milliseconds", 300_000, "session", "protocol"),
  "protocol.logout_token_chars": fixed(
    "characters",
    8192,
    "request",
    "protocol",
  ),
  "protocol.logout_token_seconds": fixed("seconds", 300, "request", "protocol"),
  "protocol.sign_on_again_seconds": fixed(
    "seconds",
    2_592_000,
    "session",
    "protocol",
  ),
  "protocol.return_path_chars": fixed(
    "characters",
    2_000,
    "session",
    "protocol",
  ),
  "protocol.sign_on_unasked_seconds": fixed(
    "seconds",
    60,
    "session",
    "protocol",
  ),
  "protocol.acting_as_ms": fixed(
    "milliseconds",
    1_800_000,
    "session",
    "protocol",
  ),
  "protocol.base_opening_minutes": fixed("minutes", 60, "session", "protocol"),
  "protocol.invitation_ms": fixed(
    "milliseconds",
    1_209_600_000,
    "address",
    "protocol",
  ),
  "protocol.link_unlocked_ms": fixed(
    "milliseconds",
    43_200_000,
    "link",
    "protocol",
  ),
  "protocol.oauth_code_ms": fixed(
    "milliseconds",
    600_000,
    "request",
    "protocol",
  ),
  "protocol.oauth_refresh_days": fixed("days", 90, "account", "protocol"),
  "protocol.application_kept_ms": fixed(
    "milliseconds",
    300_000,
    "instance",
    "protocol",
  ),
  "protocol.applications_kept": fixed("items", 100, "instance", "protocol"),
  "protocol.admin_lock_minutes": fixed("minutes", 60, "account", "protocol"),
  "link.embed_origins": fixed("items", 20, "link"),
  // Channels, directories, stores read by copy, and calls out.
  "sync.max_rows": fixed("rows", 1_000_000, "instance"),
  "webhook.failing_days_before_off": fixed("days", 5, "channel"),
  "webhook.quiet_ms": fixed("milliseconds", 3_600_000, "channel"),
  "webhook.asked_wait_ms": fixed("milliseconds", 86_400_000, "channel"),
  "webhook.former_secrets": fixed("items", 5, "channel"),
  "channel.failures_before_pause": fixed("attempts", 5, "channel"),
  "channel.deliveries_per_window": fixed("items", 20, "channel"),
  "channel.rate_window_ms": fixed("milliseconds", 3_600_000, "channel"),
  "channel.same_subject_ms": fixed("milliseconds", 300_000, "channel"),
  "channel.per_instance": fixed("channels", 50, "instance"),
  "scim.page_rows": fixed("rows", 200, "request"),
  "scim.group_members": fixed("accounts", 10_000, "request"),
  "accounts.bulk": fixed("accounts", 100, "request"),
  "people.file_rows": fixed("rows", 200, "file"),
  "people.file_bytes": fixed("bytes", 256_000, "file"),
  "people.file_bases": fixed("bases", 20, "file"),
  // A review of who has access (ADR 0150): the roles one review copies.
  "review.lines": fixed("items", 100_000, "request"),
  "notice.recipients": fixed("accounts", 500, "request"),
  "notice.subject_chars": fixed("characters", 200, "request"),
  "notice.body_chars": fixed("characters", 5000, "request"),
  "notice.per_hour": fixed("items", 5, "instance"),
  "source.tables_listed": fixed("items", 2000, "instance"),
  "timeout.mcp_call_ms": fixed("milliseconds", 60_000, "request"),
  "timeout.object_store_ms": fixed("milliseconds", 60_000, "request"),
  "timeout.object_store_connect_ms": fixed("milliseconds", 10_000, "request"),
  // Beside the wait for an answer: a MiB a second, a store's slowest disks.
  "timeout.object_store_copy_mib_ms": fixed("milliseconds", 1_000, "file"),
  "timeout.outbound_ms": fixed("milliseconds", 10_000, "request"),
  "timeout.provider_ms": fixed("milliseconds", 10_000, "request"),
  "timeout.syslog_ms": fixed("milliseconds", 5000, "request"),
  "timeout.release_check_ms": fixed("milliseconds", 10_000, "request"),
  "timeout.application_ms": fixed("milliseconds", 5_000, "request"),
  "timeout.import_call_ms": fixed("milliseconds", 30_000, "request"),
  "timeout.download_ms": fixed("milliseconds", 120_000, "request"),
  // Beside that wait, for a file of an import from another product: a MiB a second.
  "timeout.import_file_mib_ms": fixed("milliseconds", 1_000, "file"),
  "timeout.client_status_fence_ms": fixed("milliseconds", 300_000, "request"),
  "timeout.first_bytes_ms": fixed("milliseconds", 10_000, "request"),
  "timeout.refused_request_ms": fixed("milliseconds", 2000, "request"),
  "timeout.idle_connection_ms": fixed("milliseconds", 120_000, "socket"),
  "timeout.request_received_ms": fixed("milliseconds", 300_000, "request"),
  // More of what is kept, and for how long.
  "retention.closed_alerts_days": fixed("days", 90, "instance"),
  "retention.row_links_days": fixed("days", 90, "instance"),
  "retention.backup_runs_days": fixed("days", 400, "instance"),
  "backup.service_tick_ms": fixed("milliseconds", 15_000, "instance"),
  "backup.service_silence_ms": fixed("milliseconds", 90_000, "instance"),
  "retention.staged_file_hours": fixed("hours", 24, "instance"),
  // A form's answer is sent again under its key as long as its draft is kept.
  "retention.creation_key_days": fixed("days", 7, "account"),
  "trail.table_open_hours": fixed("hours", 1, "account"),
  "logs.lines_kept": fixed("items", 500, "instance"),
  "logs.bytes_kept": fixed("bytes", 524_288, "instance"),
  // What an error store is told of the log (ADR 0202).
  "reports.same_failure_ms": fixed("milliseconds", 60_000, "instance"),
  "reports.at_once": fixed("items", 5, "instance"),
  "restore.points_per_base": fixed("items", 20, "instance"),
  // Those a base makes by itself (ADR 0263), beside the ones made by hand.
  "restore.automatic_points_per_base": fixed("items", 14, "instance"),
  "retention.staged_import_seconds": fixed("seconds", 1800, "request"),
  "retention.queued_import_seconds": fixed("seconds", 7200, "request"),
  "retention.staged_workbook_seconds": fixed("seconds", 1800, "request"),
  "retention.queued_workbook_seconds": fixed("seconds", 7200, "request"),
  // More of an automation's shape.
  "automation.script_log_lines": fixed("items", 50, "automation"),
  "automation.script_log_chars": fixed("characters", 500, "automation"),
  "automation.script_error_chars": fixed("characters", 300, "automation"),
  "automation.email_recipients": fixed("items", 10, "automation"),
  // The files one mail carries. A relay takes some 10 to 35 MB, and a file is
  // a third larger once in a mail.
  "automation.email_files": fixed("items", 20, "automation"),
  "automation.email_file_bytes": fixed("bytes", 10_485_760, "automation"),
  "automation.notified_people": fixed("accounts", 50, "automation"),
  // How long one step waits, and how many of its runs wait at once.
  "automation.wait_days": fixed("days", 365, "automation"),
  "automation.waiting_runs": fixed("items", 10_000, "automation"),
  // How long a run that failed may go on from there, how many of them are kept,
  // and what each keeps of what it knew.
  "automation.rest_days": fixed("days", 14, "automation"),
  "automation.rests": fixed("items", 1_000, "automation"),
  "automation.rest_chars": fixed("characters", 1_000_000, "automation"),
  // A call's address once the row's values are in it.
  "automation.address_chars": fixed("characters", 8_000, "automation"),
  // A button pressed on many rows: those one request names, and how long it
  // goes on starting presses before it answers for the rows it reached: what
  // whoever stops them waits for.
  "automation.pressed_rows": fixed("rows", 100, "request"),
  "automation.pressing_ms": fixed("milliseconds", 1000, "request"),
  // What a trial shows of what it would have done.
  "automation.trial_steps": display("items", 50),
  // How far back a trial looks for a comment its author may read.
  "automation.trial_comments": fixed("items", 20, "automation"),
  "automation.trial_text_chars": display("characters", 2_000),
  "automation.event_depth": fixed("levels", 3, "automation"),
  // A call or a mail nobody took: its tries, and what one run waits for
  // them, all its steps together. It holds a worker meanwhile.
  "automation.call_tries": fixed("items", 3, "automation"),
  "automation.call_again_ms": fixed("milliseconds", 30_000, "automation"),
  // What a run may spend on actions that fail and that it passes over: an
  // address that does not answer, asked for each row of a loop.
  "automation.passed_ms": fixed("milliseconds", 60_000, "automation"),
  // How long a call waits for the answer of the automation it starts.
  "automation.answer_ms": fixed("milliseconds", 30_000, "automation"),
  // The runs that answer a call and are under way in one process: they are
  // made in the request, where the queue's own bound does not hold them.
  "automation.answers_at_once": fixed("items", 5, "automation"),
  "automation.answers_in_process": fixed("items", 20, "instance"),
  "automation.script_answer_bytes": fixed("bytes", 1_048_576, "automation"),
  // What a call is answered with: read up to here, then what it gives the
  // texts after it, all its fields together.
  "automation.response_bytes": fixed("bytes", 262_144, "automation"),
  "automation.response_chars": fixed("characters", 100_000, "automation"),
  // The calls that only read which one trial makes for real.
  "automation.trial_calls": fixed("items", 5, "automation"),
  // And those that the trials of one person make in a minute: past them, a
  // trial goes on without making any.
  "automation.trial_calls_a_minute": fixed("items", 60, "account"),
  // The last ceilings found outside the catalogue.
  // What the browser lets keepalive / sendBeacon carry in flight, together
  // (Fetch Living Standard): changes that outlive the page and failure
  // reports share it (`apps/web/lib/keepalive-budget.ts`).
  "browser.keepalive_bytes": fixed("bytes", 65_536, "request", "protocol"),
  "import.call_answer_bytes": fixed("bytes", 16_777_216, "request"),
  "import.link_redirects": fixed("items", 3, "request"),
  // Files of an import from another product read at the same time.
  "import.files_at_once": fixed("items", 4, "base"),
  "release.answer_bytes": fixed("bytes", 1_048_576, "request"),
  "application.document_bytes": fixed("bytes", 16_384, "request"),
  "application.address_characters": fixed("characters", 500, "request"),
  "feed.past_days": fixed("days", 183, "view"),
  "feed.future_days": fixed("days", 731, "view"),
  // What an event of a calendar feed says besides its days and its name.
  "feed.fields": fixed("items", 10, "view"),
  "feed.value_chars": fixed("characters", 500, "view"),
  "retention.staged_snapshot_seconds": fixed("seconds", 1800, "request"),
  "retention.queued_snapshot_seconds": fixed("seconds", 7200, "request"),
  "usage.active_days": fixed("days", 30, "view", "code", "display"),
  "usage.trend_days": fixed("days", 90, "view", "code", "display"),
  "auth.acting_reason_chars": fixed("characters", 200, "session"),
  "import.field_name_chars": fixed("characters", 100, "file"),
  // A name of a base, a table, a view, a folder, a dashboard, a widget, a
  // group, or a person (`labelSchema`), which the screens keep to as typed.
  "name.chars": fixed("characters", 80, "request"),
  "auth.password_chars": fixed("characters", 128, "session"),
  // Why a change is made (`reasonSchema`), as typed on a screen or sent.
  "reason.chars": fixed("characters", 500, "request"),
  "request.link_calls": fixed("items", 10, "request"),
  "automation.script_time_ms": fixed("milliseconds", 10_000, "automation"),
  "automation.script_run_ms": fixed("milliseconds", 60_000, "automation"),
  "automation.script_memory_bytes": fixed("bytes", 67_108_864, "automation"),
  "automation.script_calls": fixed("items", 100, "automation"),
  "automation.script_call_bytes": fixed("bytes", 262_144, "automation"),
  "automation.script_reply_bytes": fixed("bytes", 4_194_304, "automation"),
  "automation.script_output_bytes": fixed("bytes", 65_536, "automation"),
  "automation.script_heap_mb": fixed("mebibytes", 128, "automation"),
  "automation.script_start_ms": fixed("milliseconds", 10_000, "automation"),
  "automation.script_grace_ms": fixed("milliseconds", 2000, "automation"),
  "import.parse_heap_mb": fixed("mebibytes", 512, "file"),
  "import.scan_ms": fixed("milliseconds", 300_000, "file"),
  "import.batch_ms": fixed("milliseconds", 60_000, "file"),
  "import.calendar_dates": fixed("items", 50_000, "file"),
  "import.calendar_days": fixed("days", 366, "file"),
  "import.zip_entries": fixed("items", 2000, "file"),
  "import.zip_entry_bytes": fixed("bytes", 1_073_741_824, "file"),
  "import.zip_total_bytes": fixed("bytes", 2_147_483_648, "file"),
  "import.reads_at_once": fixed("items", 2, "instance"),
} as const satisfies Record<string, LimitEntry>;

export type LimitId = keyof typeof LIMITS;

/** A limit's value as the code keeps it. */
export function ceilingOf(id: LimitId): number {
  if (!Object.hasOwn(LIMITS, id)) throw new Error(`no limit ${id}`);
  return LIMITS[id].value;
}

/** The fields a table made here holds. */
export const MAX_TABLE_FIELDS = ceilingOf("table.fields");

/** The limits an administrator sets, in Administration's "Limits and usage". */
export type SettableLimitId = {
  [Id in LimitId]: (typeof LIMITS)[Id] extends { setBy: "limits" } ? Id : never;
}[LimitId];

export const SETTABLE_LIMITS = (Object.keys(LIMITS) as LimitId[]).filter(
  (id): id is SettableLimitId => LIMITS[id].setBy === "limits",
);

/**
 * What an administrator set, each value a whole number within its limit's
 * bounds; a limit left out keeps the catalogue's value.
 */
export const limitValuesSchema = z
  .object(
    Object.fromEntries(
      SETTABLE_LIMITS.map((id) => {
        const [floor, top] = LIMITS[id].bounds;
        return [id, z.int().min(floor).max(top).optional()];
      }),
    ) as Record<SettableLimitId, z.ZodOptional<z.ZodInt>>,
  )
  .strict();

export type LimitValues = z.output<typeof limitValuesSchema>;

/** A change of some limits: each one's value, or `null` for the catalogue's. */
export const limitChangeSchema = z
  .object(
    Object.fromEntries(
      SETTABLE_LIMITS.map((id) => [id, limitValuesSchema.shape[id].nullable()]),
    ) as Record<SettableLimitId, z.ZodNullable<z.ZodOptional<z.ZodInt>>>,
  )
  .strict();

export type LimitChange = z.output<typeof limitChangeSchema>;

/** A bounded limit's least and most, as a settings schema takes them. */
export function boundsOf(
  id:
    | "retention.trash_days"
    | "retention.restore_point_days"
    | "retention.sign_in_days",
): { min: number; max: number } {
  const [min, max] = LIMITS[id].bounds;
  return { min, max };
}

/** A limit as the instance keeps it: as set, else the catalogue's value. */
export function limitIn(id: SettableLimitId, values: LimitValues): number {
  return values[id] ?? ceilingOf(id);
}
