/**
 * Every table of the store either carries the change trail's trigger or
 * says why it does not: a removal that leaves no trace is found here
 * when the table is made, not by an audit months later (the sign-in
 * trail's purge and the restore points were, ADR 0154).
 */
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase } from "../test-database.js";

/** A trail, or what keeps one: it is what it records. */
const TRAIL = "a trail itself, append-only";
/** An act's own record, written by what it records. */
const JOURNAL = "the journal of an act, written by the act it records";
/** Changed from Administration or by the account: on the sign-in trail. */
const SIGN_IN = "each change written on the sign-in trail, by its kind";
/** A table's circuit, which the application reads and does not write. */
const CIRCUIT =
  "changed by `tableurdb_save_status_circuit` and `tableurdb_forget_status_field` alone, which write the change trail";
/** What a protocol keeps for a moment: it expires, and carries no right. */
const PASSING = "state that expires, holding no right of its own";
/** What the instance counts or remembers to work: no one's decision. */
const COUNTED = "kept by the instance to work, decided by no one";
/** A person's own marks and choices about themselves. */
const OWN = "a person's own choices about what they are told or shown";
/** What people write in a base, kept with its author and dates. */
const CONTENT = "a base's content, kept with its author and its dates";

/** The tables that do not carry `audit_catalog`, and why each does not. */
const UNTRACED: Record<string, string> = {
  audit_events: TRAIL,
  auth_events: TRAIL,
  row_signatures: TRAIL,
  external_writes: TRAIL,
  external_write_steps: TRAIL,
  external_status_events: TRAIL,
  schema_migrations: "the migrations run, written by the migrator alone",
  deliveries: JOURNAL,
  automation_runs: JOURNAL,
  backup_runs: JOURNAL,
  backup_service:
    "what the backup service says of itself, and a request it takes: each backup made is a line of `backup_runs`, its schedule a setting of the instance",
  trail_shipping: JOURNAL,
  sign_in_feeds: JOURNAL,
  notifications: JOURNAL,
  notification_digest_items: JOURNAL,
  access_reviews: "a review is its own record, closed and exported (ADR 0150)",
  access_review_lines:
    "a review is its own record, closed and exported (ADR 0150)",
  instance_settings: SIGN_IN,
  instance_smtp: SIGN_IN,
  instance_oidc: SIGN_IN,
  instance_saml: SIGN_IN,
  instance_github: SIGN_IN,
  instance_siem: SIGN_IN,
  instance_syslog: SIGN_IN,
  instance_logo: SIGN_IN,
  instance_integrations: SIGN_IN,
  installation_tokens: SIGN_IN,
  users:
    "made, changed, locked, disabled and erased on the sign-in trail; a sign-in's stamp is the trail's own `login_success`",
  password_hashes: SIGN_IN,
  totp_secrets: SIGN_IN,
  backup_codes:
    "made with a second factor added and used at a sign-in, both on the sign-in trail",
  webauthn_credentials: SIGN_IN,
  email_factors: SIGN_IN,
  sso_identities:
    "linked at a sign-in through the provider, which the sign-in trail keeps and the person is mailed; unlinked as `sso_unlinked`",
  sessions:
    "opened and ended on the sign-in trail; one that expires is deleted by the purge",
  oauth_clients: SIGN_IN,
  emergency_access: "an opening of a base, on the change trail as `access`",
  former_fields:
    "written as a field is deleted for good, which the change trail tells",
  option_renames:
    "written as a field's options are given other names, which the change trail tells",
  webhook_former_secrets:
    "kept as a webhook is given another secret, which the change trail tells; gone once their time is up",
  status_circuits: CIRCUIT,
  status_states: CIRCUIT,
  status_transitions: CIRCUIT,
  status_transition_grants: CIRCUIT,
  login_challenges: PASSING,
  api_creations: PASSING,
  webauthn_challenges: PASSING,
  email_otp_codes: PASSING,
  oauth_states: PASSING,
  oauth_authorization_codes: PASSING,
  oauth_refresh_tokens: PASSING,
  password_resets: PASSING,
  signup_requests: PASSING,
  ephemeral_locks: PASSING,
  rate_windows: PASSING,
  sign_in_failures:
    "failed sign-ins on an address with no account, each on the sign-in trail",
  live_sockets: PASSING,
  staged_uploads: PASSING,
  jobs: PASSING,
  source_load_minute: COUNTED,
  usage_daily: COUNTED,
  release_status: COUNTED,
  automation_figures: COUNTED,
  automation_matches: COUNTED,
  automation_run_pace: COUNTED,
  automation_waits: COUNTED,
  automation_rests: COUNTED,
  form_answers: COUNTED,
  automation_runs_begun: COUNTED,
  integration_schedules: COUNTED,
  instance_alerts: COUNTED,
  alert_optouts: OWN,
  role_end_notices: COUNTED,
  recent_tables: OWN,
  pins: OWN,
  row_followers: OWN,
  notification_preferences: OWN,
  notification_mutes: OWN,
  notification_defaults: SIGN_IN,
  comments: CONTENT,
  row_proposals: CONTENT,
  attachments: CONTENT,
  external_statuses: CONTENT,
  external_enrichment_values: CONTENT,
};

describe("the tables of the store", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    const created = await createTestDatabase("traced");
    db = created.db;
    close = created.close;
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("each carry the change trail's trigger, or say why they do not", async () => {
    const { rows } = await sql<{ name: string; traced: boolean }>`
      select c.relname as name,
        exists (
          select 1 from pg_trigger g join pg_proc p on p.oid = g.tgfoid
          where g.tgrelid = c.oid and not g.tgisinternal
            and p.proname = 'audit_catalog'
        ) as traced
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p')
        and not c.relispartition
      order by 1
    `.execute(db);
    const untraced = rows.filter((row) => !row.traced).map((row) => row.name);
    // A new table without the trigger says why; one that gained it, or
    // went, leaves the list.
    expect(untraced.filter((name) => UNTRACED[name] === undefined)).toEqual([]);
    const traced = new Set(
      rows.filter((row) => row.traced).map((row) => row.name),
    );
    const known = new Set(rows.map((row) => row.name));
    expect(
      Object.keys(UNTRACED).filter(
        (name) => traced.has(name) || !known.has(name),
      ),
    ).toEqual([]);
  });
});
