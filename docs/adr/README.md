# Architecture decision records

A history of decisions, not a description of the product: what is true today
is in [`ARCHITECTURE.md`](../../ARCHITECTURE.md), which prevails over an older
record.

A record is written only for a choice that changes a contract: the data kept,
security, an API or another public interface, how an instance is deployed or
upgraded. Any other choice is explained in its pull request.

Each record states one decision, why it was taken, what it costs, and what was
rejected. A record's **Context**, **Decision**, **Consequences** and
**Rejected** are frozen at its date (present tense there is the past of that
day): a later record supersedes or amends it. Only the **Status** line, the
`Amends:` / `Supersedes:` headers, and this index's Status column grow when a
later record names it.

A record that changes earlier ones names them in its header (`Amends:`,
`Supersedes:`), and each of those names it in its Status, in its file and in
this index. `pnpm check:conventions` refuses a link that is missing from one
of these places.

One exception, on 2026-12-11, when the project moved from AGPL-3.0-or-later
to the MIT License: records were corrected in place. 0001 and 0096 carry a
dated note on the license. 0004, 0006, 0010, 0012, 0021 and 0025 no longer
describe other projects beyond what their decision needs. 0006, 0012, 0042
and 0043 say whose terms, reading or recommendation they rest on. No
decision changed.

Records 0001 to 0020 were accepted on 2026-11-07, after a review that
challenged every piece of the stack on its merits, regardless of the code
already written. A second review the same day measured the code instead of
asserting: it superseded 0001 and added 0021 to 0026. The later records were
accepted as the work they decide was done; each carries its own date.

The index below is by domain. A title there may be worded otherwise than in its
record, whose number and file never change.

## Platform and toolchain

| #                                                            | Decision                                                                      | Status                                                                            |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| [0001](0001-typescript-end-to-end.md)                        | TypeScript end to end                                                         | Superseded by 0021                                                                |
| [0014](0014-runtime-and-toolchain.md)                        | Node 26, pnpm 11, compiled API, strict type-checked linting                   | Accepted; amended by 0097                                                         |
| [0019](0019-deployment.md)                                   | Single container image, offline install, no telemetry                         | Accepted; amended by 0097, 0102 and 0239                                          |
| [0020](0020-kept-as-is.md)                                   | Stack components reviewed and kept                                            | Accepted; exceljs row amended by 0025                                             |
| [0021](0021-typescript-end-to-end-measured.md)               | TypeScript end to end (rationale by shared code); CodeMirror 6 formula editor | Accepted                                                                          |
| [0022](0022-application-services.md)                         | One application service layer behind every transport                          | Accepted                                                                          |
| [0048](0048-versions-and-releases.md)                        | Semantic versioning, release tags, labeled images                             | Accepted; amended by 0200, 0201                                                   |
| [0061](0061-release-only-what-was-checked.md)                | Releases publish only verified images, for amd64 and arm64                    | Accepted; amended by 0100                                                         |
| [0096](0096-license-shown-and-shipped.md)                    | License notices for the app and its bundled libraries                         | Accepted                                                                          |
| [0097](0097-records-brought-up-to-date.md)                   | Errata: statements in seven earlier records that no longer hold               | Accepted (amends 0004, 0005, 0010, 0014, 0017, 0018, 0019)                        |
| [0100](0100-release-scan-reads-node-packages.md)             | Releases blocked by fixable advisories in Node.js packages                    | Accepted (amends 0061)                                                            |
| [0102](0102-more-records-brought-up-to-date.md)              | Errata: statements in seven more records that no longer hold                  | Accepted (amends 0006, 0009, 0012, 0019, 0024, 0026, 0088); amended by 0104, 0107 |
| [0200](0200-compatibility-and-deprecation-from-1-0.md)       | Compatibility and deprecation policy from 1.0                                 | Accepted (amends 0048)                                                            |
| [0201](0201-a-release-carries-what-an-install-is-made-of.md) | One archive per release to install and update from                            | Accepted (amends 0048)                                                            |
| [0222](0222-the-product-is-named-tableurdb.md)               | The product is named TableurDB, and its schema begins anew                    | Accepted (amends 0004, 0090, 0207)                                                |
| [0239](0239-an-install-without-a-container.md)               | An install without a container, as a systemd service                          | Accepted (amends 0019); amended by 0251                                           |
| [0252](0252-the-public-site-is-written-here.md)              | The public site is written in this repository, and published from the other   | Accepted                                                                          |

## Storage and data model

| #                                                | Decision                                                             | Status                                       |
| ------------------------------------------------ | -------------------------------------------------------------------- | -------------------------------------------- |
| [0002](0002-two-planes.md)                       | Two planes: the PostgreSQL control plane and the client databases    | Accepted                                     |
| [0003](0003-postgresql-only-internal-store.md)   | PostgreSQL as the only internal store                                | Accepted; amended by 0119, 0172              |
| [0004](0004-kysely-and-sql-migrations.md)        | Kysely, `pg`, plain SQL migrations, generated types                  | Accepted; amended by 0097, 0106, 0222        |
| [0009](0009-no-redis.md)                         | No Redis                                                             | Accepted; amended by 0102, 0104, 0132        |
| [0010](0010-file-storage.md)                     | File storage: local disk by default, S3 optional                     | Accepted; amended by 0097, 0214              |
| [0017](0017-schema-per-base.md)                  | One PostgreSQL schema per base                                       | Not built: deferred by 0097; amended by 0161 |
| [0023](0023-exact-numbers.md)                    | Decimals and 64-bit integers serialized as strings                   | Accepted                                     |
| [0060](0060-rows-ordered-by-hand.md)             | Manual row ordering, separate from the row sequence                  | Accepted                                     |
| [0063](0063-the-row-id-as-a-field.md)            | Row ID exposed as a field                                            | Accepted                                     |
| [0066](0066-encryption-key-ids.md)               | Encryption key ring: key identifiers, per-purpose keys, rotation     | Accepted                                     |
| [0106](0106-a-migration-asks-before-any-runs.md) | Migration preflight checks                                           | Accepted (amends 0004); amended by 0131      |
| [0136](0136-a-file-no-cell-holds-is-released.md) | Orphaned file cleanup and storage quotas                             | Accepted (amends 0132)                       |
| [0172](0172-the-store-keeps-its-sessions.md)     | Session-level PostgreSQL connections required; PostgreSQL 16 minimum | Accepted (amends 0003)                       |
| [0214](0214-a-store-is-signed-before-a-sweep.md) | Files nobody names deleted only by a database alone on the store     | Accepted (amends 0010)                       |

## Read engine and performance

| #                                                       | Decision                                                                | Status                                              |
| ------------------------------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------- |
| [0005](0005-multi-dialect-read-engine.md)               | Multi-dialect read engine, one SQL compiler per dialect                 | Refusal rule amended by 0027; amended by 0097, 0187 |
| [0027](0027-engine-limits-shown-not-refused.md)         | Engine-specific numeric limits surfaced instead of refused              | Accepted                                            |
| [0035](0035-dashboard-charts.md)                        | Dashboard charts: aggregation in the source, rendering with ECharts     | Accepted; amended by 0294                           |
| [0110](0110-a-read-has-a-budget-in-bytes.md)            | Memory budget for reads                                                 | Accepted; amended by 0132, 0161                     |
| [0138](0138-the-sql-of-each-field-type-in-one-entry.md) | One registry entry per field type for its SQL                           | Accepted                                            |
| [0152](0152-a-pivot-table-on-a-dashboard.md)            | Pivot tables on dashboards                                              | Accepted                                            |
| [0253](0253-a-filter-a-whole-dashboard-shares.md)       | A filter a whole dashboard shares, chosen by its reader                 | Accepted (extends 0035, 0108)                       |
| [0294](0294-a-dashboard-says-what-is-so.md)             | A dashboard draws the dates without a row, and withholds what is hidden | Accepted (amends 0035)                              |
| [0295](0295-a-figure-opens-its-rows.md)                 | A dashboard's figure opens the rows it is worked out from               | Accepted (extends 0035, 0152, 0253)                 |
| [0296](0296-a-figure-beside-the-one-before.md)          | A dashboard's figure is shown beside the one of the period before       | Accepted (extends 0035, 0253, 0295)                 |
| [0297](0297-a-dashboard-holds-a-text.md)                | A dashboard holds a text among its figures                              | Accepted (extends 0035, 0253)                       |
| [0298](0298-a-dashboard-goes-to-the-trash.md)           | A dashboard goes to the trash, and is copied                            | Accepted (extends 0035, 0265)                       |
| [0299](0299-a-figure-has-a-goal.md)                     | A figure has a goal                                                     | Accepted (extends 0035, 0296)                       |
| [0300](0300-a-reader-chooses-what-dates-cover.md)       | A reader chooses what a dashboard's dates cover                         | Accepted (extends 0035, 0253, 0299)                 |
| [0301](0301-a-mark-filters-its-dashboard.md)            | A mark filters its dashboard                                            | Accepted (extends 0253, 0295)                       |
| [0302](0302-a-form-is-tried-first.md)                   | A form is tried before it is sent                                       | Accepted (extends 0136, 0291, 0293)                 |
| [0303](0303-an-embedded-page-takes-its-height.md)       | An embedded page takes its height                                       | Accepted (extends 0067)                             |
| [0304](0304-a-dashboard-says-when-it-was-read.md)       | A dashboard says when it was read                                       | Accepted (extends 0294)                             |
| [0306](0306-a-dashboard-starts-from-a-table.md)         | A dashboard starts from a table                                         | Accepted (extends 0035)                             |
| [0195](0195-a-views-sort-is-read-by-an-index.md)        | Index-backed view sorting                                               | Accepted; amended by 0224                           |
| [0224](0224-a-text-sorts-by-its-start.md)               | A text sorts by its first 500 characters                                | Accepted (amends 0195)                              |
| [0258](0258-a-sort-a-clients-index-serves.md)           | A sort the client's own index serves                                    | Accepted (extends 0195)                             |

## Fields, formulas, and row writes

| #                                                       | Decision                                                      | Status                                                     |
| ------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------- |
| [0036](0036-formula-errors.md)                          | Formula errors returned beside values (`tableurdb_errors`)    | Accepted                                                   |
| [0103](0103-a-write-compared-with-what-was-seen.md)     | Optimistic concurrency control on native table writes         | Accepted                                                   |
| [0311](0311-a-setting-saved-meanwhile.md)               | A setting is never saved over a colleague's unknowingly       | Accepted                                                   |
| [0116](0116-a-conversion-keeps-what-fits.md)            | Field type conversion: keep what fits, report what does not   | Accepted                                                   |
| [0141](0141-a-fields-rules-on-its-values.md)            | Field validation rules: bounds, length, input mask            | Accepted; amended by 0210, 0233, 0254, 0313                |
| [0210](0210-a-date-keeps-to-a-span.md)                  | A date or an instant keeps to an earliest and a latest        | Accepted (amends 0141)                                     |
| [0233](0233-a-formula-is-a-rule-of-its-rows.md)         | A formula is a rule of its rows: false refuses the write      | Accepted (amends 0141); amended by 0273                    |
| [0228](0228-a-new-row-starts-from-a-template.md)        | A new row may start from a template of its table              | Accepted                                                   |
| [0254](0254-a-new-row-takes-what-its-fields-give.md)    | A new row takes a value, the day or its maker from its fields | Accepted (amends 0141); amended by 0273                    |
| [0313](0313-what-was-kept-comes-back-as-it-was.md)      | What was kept comes back as it was, under the names of today  | Accepted (amends 0089, 0141, 0229)                         |
| [0281](0281-a-deleted-fields-name-stays-taken.md)       | A field deleted for good leaves its name to no other          | Accepted (amends 0032)                                     |
| [0229](0229-settings-follow-a-renamed-option.md)        | What names an option follows it when it is renamed            | Accepted; amended by 0313                                  |
| [0237](0237-a-change-proposed-to-a-row.md)              | A change proposed to a row, written once accepted             | Accepted; amended by 0238                                  |
| [0238](0238-a-tables-proposals-that-wait.md)            | A table's proposals that wait, marked and listed              | Accepted (amends 0237)                                     |
| [0248](0248-what-is-said-of-a-cell-and-what-it-held.md) | What is said of a cell, and what it held                      | Accepted (extends 0016, 0122)                              |
| [0272](0272-a-comment-carries-files.md)                 | A comment carries files                                       | Accepted (extends 0122, 0136, 0248, 0264); amended by 0280 |
| [0257](0257-someone-follows-what-is-said-of-a-row.md)   | Someone follows what is said of a row                         | Accepted (extends 0123, 0248)                              |

## Client databases (sources)

| #                                                       | Decision                                                          | Status                                                                |
| ------------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------- |
| [0006](0006-external-sources.md)                        | External sources: live reads and writes on client databases       | Sign-in and TLS lines superseded by 0026; amended by 0046, 0102, 0126 |
| [0024](0024-sql-server-authentication-and-oracle.md)    | SQL Server authentication and the Oracle dialect                  | Superseded by 0026 and 0047; amended by 0102                          |
| [0026](0026-source-connections.md)                      | Source connections: dedicated account, verified TLS               | Accepted; amended by 0102, 0139                                       |
| [0028](0028-writes-to-client-tables.md)                 | Writes to client tables: compare under lock, three-step record    | Accepted; amended by 0312                                             |
| [0031](0031-changes-made-elsewhere.md)                  | Detecting external changes: version column or Change Tracking     | Accepted                                                              |
| [0032](0032-fields-added-to-client-tables.md)           | Enrichment fields in a side table of the client database          | Accepted; amended by 0046, 0281                                       |
| [0034](0034-synced-tables.md)                           | Synced tables: refreshed copies of source tables                  | Accepted                                                              |
| [0046](0046-control-plane-enrichment.md)                | Enrichment fields in the control plane when no side schema exists | Accepted (amends 0032); amended by 0182                               |
| [0047](0047-oracle-dialect-spike.md)                    | Oracle dialect: thin driver, five-engine conformance suite        | Accepted                                                              |
| [0088](0088-stores-read-from-a-copy.md)                 | Non-SQL sources read from a copy                                  | Superseded by 0206; amended by 0102, 0104                             |
| [0090](0090-a-base-held-in-a-source.md)                 | Bases hosted in a schema of a client database                     | Accepted (extends 0006); amended by 0222                              |
| [0104](0104-two-stores-read-from-a-copy.md)             | Non-SQL sources limited to two stores                             | Superseded by 0206                                                    |
| [0107](0107-sqlite-is-no-longer-a-source.md)            | SQLite sources removed                                            | Accepted (amends 0102)                                                |
| [0182](0182-a-client-write-holds-no-connection-here.md) | No control-plane connection held during client table writes       | Accepted (amends 0046)                                                |
| [0187](0187-a-date-and-time-of-any-year.md)             | MySQL and MariaDB time zone handling for dates of any year        | Accepted (amends 0005, 0184)                                          |
| [0206](0206-a-source-speaks-sql.md)                     | Sources without SQL removed                                       | Accepted (supersedes 0088, 0104)                                      |
| [0312](0312-a-clients-table-keyed-anew.md)              | What is kept for client rows follows them to another primary key  | Accepted (amends 0028, 0033, 0119)                                    |

## Audit trail

| #                                                    | Decision                                                     | Status                                              |
| ---------------------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------- |
| [0007](0007-guarantees-per-storage.md)               | Audit, lock, and signature guarantees per storage type       | Accepted; amended by 0124                           |
| [0069](0069-change-trail-retention.md)               | Audit trail retention                                        | Accepted; amended by 0132                           |
| [0089](0089-putting-a-value-back.md)                 | Restoring a previous value as a new audited change           | Accepted; amended by 0313                           |
| [0093](0093-table-open-trail.md)                     | Opt-in read auditing per table                               | Accepted                                            |
| [0119](0119-the-trail-answers-to-its-owner.md)       | Audit trail owned by a separate database role                | Accepted (amends 0003); amended by 0166, 0180, 0313 |
| [0120](0120-the-trail-leaves-a-copy-out-of-reach.md) | Audit trail export to external storage                       | Accepted; amended by 0121, 0174                     |
| [0121](0121-the-whole-trail-leaves.md)               | Complete audit trail export with database-assigned ordering  | Accepted (amends 0120); amended by 0174             |
| [0154](0154-what-leaves-a-trail-says-so.md)          | Exports and purges of the audit trail are themselves audited | Accepted                                            |
| [0174](0174-the-copy-carries-every-trail.md)         | Audit export covers signatures and client tables             | Accepted (amends 0120, 0121)                        |
| [0231](0231-a-long-list-keeps-what-changed.md)       | A long list of links keeps what changed in it                | Accepted                                            |

## Statuses and signatures

| #                                                                  | Decision                                                        | Status                                                                                    |
| ------------------------------------------------------------------ | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [0033](0033-statuses-on-client-rows.md)                            | Statuses and signatures on client rows, sealed by a fingerprint | Accepted; amended by 0118, 0124, 0137, 0312                                               |
| [0118](0118-a-seal-knows-how-it-was-read.md)                       | Versioned seal formats, verified in the format they were made   | Accepted (amends 0033); amended by 0184                                                   |
| [0124](0124-configurable-status-circuits.md)                       | Configurable status workflows per table                         | Accepted (amends 0007, 0033); amended by 0130, 0133, 0162, 0166, 0167                     |
| [0130](0130-taking-a-circuit-step.md)                              | Workflow transitions as a permission, restricted by role        | Accepted (amends 0124); its client tables' part superseded by 0137; amended by 0133, 0171 |
| [0133](0133-a-row-state-field.md)                                  | Row status available as a field                                 | Accepted (amends 0124)                                                                    |
| [0137](0137-a-client-table-has-its-own-circuit.md)                 | Status workflows on client tables                               | Accepted (supersedes 0130 in part)                                                        |
| [0166](0166-a-row-follows-the-table-it-is-in.md)                   | Status rules enforced from the table a trigger runs on          | Accepted (amends 0119, 0124)                                                              |
| [0167](0167-a-copy-keeps-its-status-circuit.md)                    | Table copies keep their status workflow                         | Accepted (amends 0117, 0124)                                                              |
| [0171](0171-an-account-with-no-password-signs-with-its-sign-in.md) | Signing by accounts without a password                          | Accepted (amends 0130)                                                                    |
| [0180](0180-a-seal-holds-what-the-row-shows.md)                    | Seals cover linked data stored outside the row                  | Accepted (amends 0119)                                                                    |
| [0184](0184-a-seal-keeps-a-dates-time-of-day.md)                   | Seals include the time part of date columns                     | Accepted (amends 0118); amended by 0187                                                   |

## Access control

| #                                                                  | Decision                                                               | Status                                                                                              |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| [0016](0016-field-and-row-rules-in-the-engine.md)                  | Field and row rules enforced by the read engine                        | Accepted; amended by 0112, 0215                                                                     |
| [0057](0057-administration-grants-bases.md)                        | Instance-level control of base access, with audited grants             | Accepted                                                                                            |
| [0109](0109-acting-holds-the-persons-rules.md)                     | Impersonation is bound by the impersonated user's rules                | Accepted (amends 0091)                                                                              |
| [0112](0112-row-rules-hold-after-writes.md)                        | Row rules checked against the resulting row on write                   | Accepted; amended by 0246                                                                           |
| [0246](0246-a-creation-is-one-write.md)                            | A new row and its links are one write                                  | Accepted (amends 0112)                                                                              |
| [0256](0256-an-answer-begun-waits-in-its-visitors-browser.md)      | An answer begun on a public form waits in its visitor's browser        | Accepted                                                                                            |
| [0127](0127-permissions-of-a-base.md)                              | Permission-based base roles                                            | Accepted; superseded in part by 0131; amended by 0129                                               |
| [0128](0128-made-roles.md)                                         | Custom base roles                                                      | Accepted; superseded in part by 0131; amended by 0129                                               |
| [0129](0129-rows-leave-by-export.md)                               | Separate export permission for roles and API tokens                    | Accepted (amends 0127, 0128); superseded in part by 0131; amended by 0179                           |
| [0131](0131-attributions.md)                                       | Unified role assignments; delegated access                             | Accepted (supersedes 0126, 0127, 0128, 0129 in part); amended by 0144, 0155, 0179, 0211, 0269, 0310 |
| [0134](0134-every-way-in-declares-what-it-asks.md)                 | Declared authorization on every entry point                            | Accepted (amends 0071, 0126)                                                                        |
| [0142](0142-a-persons-attributes-in-a-rule.md)                     | User attributes in row rules (ABAC)                                    | Accepted; amended by 0143, 0145, 0234                                                               |
| [0143](0143-a-change-of-someones-attributes-is-told.md)            | Notification and reason on user attribute changes                      | Accepted                                                                                            |
| [0144](0144-a-fields-access-holds-on-its-attributions-rows.md)     | Field permissions scoped to the rows of the granting role              | Accepted                                                                                            |
| [0145](0145-a-field-on-some-of-a-rules-rows.md)                    | Conditional field permissions within a row rule                        | Accepted                                                                                            |
| [0146](0146-a-role-given-until-a-date.md)                          | Role expiry dates                                                      | Accepted; amended by 0147                                                                           |
| [0147](0147-a-roles-end-from-administration.md)                    | Role expiry managed from Administration, administration roles included | Accepted                                                                                            |
| [0148](0148-a-notice-before-a-role-ends.md)                        | Notice before a role expires                                           | Accepted                                                                                            |
| [0150](0150-a-review-of-who-has-access.md)                         | Access reviews                                                         | Accepted; amended by 0235                                                                           |
| [0151](0151-access-is-a-persons-decision.md)                       | Base access granted by people only, never by tokens                    | Accepted; amended by 0178                                                                           |
| [0179](0179-what-leaves-goes-through-the-roles-that-let-it-out.md) | Every export path restricted to roles with the export permission       | Accepted (amends 0099, 0129, 0131)                                                                  |
| [0198](0198-changing-a-shared-view-or-webhook.md)                  | Changing a linked view or a webhook requires the rights it exposes     | Accepted                                                                                            |
| [0245](0245-a-link-shows-the-fields-it-was-made-with.md)           | A view's link shows no field added since, until someone says so        | Accepted (extends 0198)                                                                             |
| [0209](0209-workspaces-above-bases.md)                             | Workspaces above bases, teams as their groups                          | Accepted; amended by 0213                                                                           |
| [0211](0211-a-member-may-open-some-views.md)                       | A table role may open only some shared views                           | Accepted (amends 0131); amended by 0215, 0310                                                       |
| [0213](0213-a-workspace-is-run-from-its-screens.md)                | A workspace run, left and deleted from its screens                     | Accepted (amends 0209)                                                                              |
| [0215](0215-a-view-that-limits-is-a-rule.md)                       | A view that limits a member is read and guarded as a rule              | Accepted (amends 0016, 0211)                                                                        |
| [0310](0310-who-reads-a-table-whole-manages-its-fields.md)         | A rule that keeps part of a table keeps its fields from being managed  | Accepted (amends 0131, 0211)                                                                        |
| [0234](0234-a-persons-attributes-from-a-sign-in.md)                | User attributes taken from OIDC and SAML claims at sign-in             | Accepted (amends 0142)                                                                              |
| [0235](0235-a-review-that-starts-again.md)                         | Access reviews that start again at an interval                         | Accepted (amends 0150)                                                                              |

## Authentication and accounts

| #                                                                  | Decision                                                                    | Status                                               |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------- | ---------------------------------------------------- |
| [0015](0015-authentication-libraries.md)                           | Authentication libraries                                                    | Accepted                                             |
| [0038](0038-scim-provisioning.md)                                  | SCIM 2.0 provisioning; groups mapped to base roles                          | Accepted; groups by SCIM alone superseded by 0070    |
| [0042](0042-instance-controls.md)                                  | Sign-in log, maintenance mode, required second factor, support access       | Grants part superseded by 0057; no lock, by 0043     |
| [0043](0043-security-policy.md)                                    | Configurable security policy: lockout, MFA, passwords, sessions             | Accepted (refines 0042); amended by 0114, 0132, 0163 |
| [0044](0044-account-policies.md)                                   | Who may create bases and tokens; invitations; idle accounts; lockout alerts | Accepted (extends 0043); amended by 0132             |
| [0051](0051-admin-account-erasure.md)                              | Administrator-initiated account erasure                                     | Erase-when-disabled part superseded by 0059          |
| [0053](0053-sso-prove-and-sso-only.md)                             | SSO verified on save; SSO-only mode with administrator break-glass          | Accepted; amended by 0114, 0204                      |
| [0055](0055-signin-allowlist.md)                                   | Sign-in IP allowlist (CIDR)                                                 | Accepted                                             |
| [0058](0058-signup-proves-address.md)                              | Email verification before account creation                                  | Accepted; amended by 0164, 0176                      |
| [0059](0059-delete-account-in-one-step.md)                         | One-step account deletion by an administrator                               | Accepted; amended by 0177                            |
| [0070](0070-local-groups.md)                                       | Local groups                                                                | Accepted                                             |
| [0080](0080-install-token.md)                                      | First administrator created with an install token                           | Accepted                                             |
| [0081](0081-account-data-export.md)                                | Personal data export                                                        | Accepted; amended by 0173                            |
| [0082](0082-operator-way-back-in.md)                               | Command-line administrator recovery                                         | Accepted                                             |
| [0085](0085-code-by-email-second-factor.md)                        | Email codes as a second factor, except for administrators                   | Accepted; amended by 0163                            |
| [0095](0095-guesses-take-turns.md)                                 | Serialized credential checks to prevent parallel guessing                   | Accepted (completes 0043); amended by 0162           |
| [0111](0111-saml-trusts-an-address-when-told.md)                   | SAML email matching only when explicitly trusted                            | Accepted; amended by 0164                            |
| [0114](0114-sign-on-holds-to-its-provider.md)                      | SSO accounts bound to the provider's subject identifier                     | Accepted (amends 0043, 0053)                         |
| [0157](0157-a-second-factor-added-is-told.md)                      | Notification when a second factor is added                                  | Accepted                                             |
| [0158](0158-an-address-locks-in-the-database.md)                   | Lockout for unknown email addresses, stored in the database                 | Accepted                                             |
| [0159](0159-an-ipv6-client-counts-by-its-network.md)               | IPv6 clients rate-limited by network prefix                                 | Accepted (amends 0132)                               |
| [0162](0162-every-proof-is-held-as-a-sign-in.md)                   | One lockout policy for every credential check                               | Accepted (amends 0095, 0124)                         |
| [0164](0164-an-address-is-proved-before-it-counts.md)              | Address ownership verified before an account is created or linked           | Accepted (amends 0058, 0111)                         |
| [0173](0173-the-account-file-names-every-column-of-the-account.md) | Personal data export coverage checked against the schema                    | Accepted (amends 0081)                               |
| [0176](0176-a-sign-up-link-lets-its-mailbox-choose.md)             | Password chosen through the sign-up verification link                       | Accepted (amends 0058)                               |
| [0194](0194-a-saml-response-signed-where-its-provider-signs.md)    | SAML signature accepted on the response or the assertion                    | Accepted (amends 0050)                               |
| [0204](0204-an-identity-provider-of-ones-own.md)                   | Self-hosted identity providers: private CA, SAML begun at the provider      | Accepted (amends 0053)                               |
| [0230](0230-sign-in-with-a-github-account.md)                      | Sign-in with a GitHub account, held to an organization                      | Accepted (extends 0053, 0114)                        |
| [0270](0270-ones-own-address.md)                                   | A person moves their account to another address, proved by a code           | Accepted (amends 0165)                               |

## Administration

| #                                                               | Decision                                                                      | Status                                                                                                                                     |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| [0050](0050-operator-integrations-ui.md)                        | SMTP, OIDC, and SAML configured in the UI; environment variables as bootstrap | Accepted (amended by 0083, 0092, 0165 and 0194)                                                                                            |
| [0052](0052-operator-mail.md)                                   | Operator announcements by email                                               | Accepted                                                                                                                                   |
| [0054](0054-support-role.md)                                    | Helpdesk role                                                                 | Accepted; its column superseded by 0131; amended by 0163                                                                                   |
| [0071](0071-auditor.md)                                         | Read-only auditor role                                                        | Accepted (extends 0054); its column superseded by 0131; its list of what an auditor may call superseded by 0134; amended by 0163           |
| [0072](0072-instance-identity.md)                               | Instance branding: name, logo, email sender                                   | Accepted; amended by 0225                                                                                                                  |
| [0073](0073-proof-before-a-change.md)                           | Re-authentication for every administrative change                             | Accepted                                                                                                                                   |
| [0074](0074-emergency-access.md)                                | Base owners notified of administrator access                                  | Accepted (extends 0057); amended by 0177                                                                                                   |
| [0075](0075-handing-over.md)                                    | Offboarding: transferring a user's work                                       | Accepted; amended by 0177                                                                                                                  |
| [0083](0083-environment-holds-what-it-sets.md)                  | Environment-managed settings shown read-only                                  | Accepted (amends 0050)                                                                                                                     |
| [0086](0086-administration-api.md)                              | Administration API with dedicated tokens                                      | Accepted; amended by 0185                                                                                                                  |
| [0087](0087-process-log.md)                                     | Recent process logs in Administration                                         | Accepted (extends 0018)                                                                                                                    |
| [0091](0091-acting-as.md)                                       | Audited impersonation by administrators                                       | Accepted; amended by 0109, 0126, 0186, 0189                                                                                                |
| [0126](0126-delegated-administration.md)                        | Delegated administration: account manager, source manager                     | Accepted (amends 0006, 0091); superseded in part by 0131; its list of what each part opens superseded by 0134; amended by 0163, 0165, 0269 |
| [0140](0140-one-place-for-what-is-relaxed.md)                   | Central registry of relaxed security requirements                             | Accepted (amends 0125, 0139); amended by 0161                                                                                              |
| [0163](0163-every-role-of-administration-has-its-own-factor.md) | A personal second factor required for every administration role               | Accepted (amends 0043, 0054, 0071, 0085, 0126)                                                                                             |
| [0165](0165-a-listed-address-is-an-administrator-s.md)          | Administrator role bound to `ADMIN_EMAILS`                                    | Accepted (amends 0050, 0126); amended by 0270                                                                                              |
| [0177](0177-taking-bases-is-a-way-in.md)                        | Reason and owner notification when an administrator takes over bases          | Accepted (amends 0059, 0074, 0075)                                                                                                         |
| [0185](0185-the-map-tile-server-is-set-on-screen.md)            | Map tile server configured in the UI only                                     | Accepted (amends 0086)                                                                                                                     |
| [0186](0186-acting-gives-the-administrator-no-role.md)          | No privilege gain while impersonating                                         | Accepted (amends 0091)                                                                                                                     |
| [0189](0189-acting-tells-the-bases-owners.md)                   | Base owners notified of impersonated changes                                  | Accepted (amends 0091)                                                                                                                     |
| [0190](0190-administration-in-one-rail.md)                      | Administration navigation in one sidebar, with settings search                | Accepted                                                                                                                                   |

## Transport and network security

| #                                                           | Decision                                               | Status                                                                      |
| ----------------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------- |
| [0029](0029-https-only.md)                                  | HTTPS only, with a built-in certificate authority      | Accepted; amended by 0196, 0199                                             |
| [0030](0030-every-connection-encrypted.md)                  | Verified TLS on every outbound connection              | Accepted; amended by 0139                                                   |
| [0125](0125-one-outbound-service.md)                        | Central outbound request service                       | Accepted (amends 0092); amended by 0135, 0140, 0175, 0188, 0220, 0260, 0283 |
| [0283](0283-a-webhook-outlives-an-outage.md)                | A webhook outlives an outage of its address            | Accepted (amends 0125)                                                      |
| [0135](0135-the-last-calls-through-the-outbound-service.md) | Remaining outbound calls moved to the outbound service | Accepted (amends 0125); amended by 0260                                     |
| [0260](0260-calls-leave-by-the-operators-proxy.md)          | Outbound calls through a corporate proxy               | Accepted (amends 0125, 0135)                                                |
| [0207](0207-one-signature-for-what-leaves.md)               | Outbound calls signed as Standard Webhooks             | Accepted (amends 0056); amended by 0222, 0287                               |
| [0139](0139-plaintext-source-opt-in.md)                     | Opt-in plaintext connections per source                | Accepted (amends 0026, 0030); amended by 0140                               |
| [0196](0196-the-instances-port-speaks-http2.md)             | HTTP/2 support                                         | Accepted (amends 0029)                                                      |
| [0199](0199-a-declared-proxy-may-forward-in-clear.md)       | Opt-in plain HTTP from a trusted reverse proxy         | Accepted (amends 0029)                                                      |

## API, tokens, and MCP

| #                                                      | Decision                                                              | Status                                  |
| ------------------------------------------------------ | --------------------------------------------------------------------- | --------------------------------------- |
| [0040](0040-mcp-server.md)                             | MCP server over HTTP and an interactive API reference                 | Accepted                                |
| [0205](0205-the-apis-document-writes-programs.md)      | OpenAPI documents written for client generators                       | Accepted                                |
| [0221](0221-records-written-by-their-key.md)           | Records created or updated by a unique field, in one call             | Accepted                                |
| [0277](0277-records-written-by-a-filter.md)            | Records changed or deleted by a filter, their number given            | Accepted                                |
| [0247](0247-a-creation-sent-again.md)                  | A creation sent again under its key makes nothing twice               | Accepted                                |
| [0208](0208-a-list-goes-on-from-its-last-record.md)    | Records listed page after page without missing any                    | Accepted; amended by 0218               |
| [0218](0218-a-list-counts-its-records-once.md)         | A list's total counted on its first page, not on each                 | Accepted (amends 0208)                  |
| [0232](0232-what-changed-since.md)                     | What changed in a table since a place, for a kept copy                | Accepted                                |
| [0243](0243-figures-by-group-for-a-program.md)         | Counts, sums and means by group, for a program                        | Accepted                                |
| [0279](0279-the-first-records-of-each-group.md)        | The first records of each group, for a program                        | Accepted                                |
| [0255](0255-a-program-undoes-its-own-write.md)         | A write of the API undone by the change it answered                   | Accepted                                |
| [0264](0264-comments-for-programs.md)                  | What is said of a row, read and written by a program                  | Accepted (extends 0040, 0248)           |
| [0079](0079-api-token-allow-delete.md)                 | API tokens with write access but no delete                            | Accepted; amended by 0269               |
| [0094](0094-oauth-for-applications.md)                 | OAuth 2.0 applications: authorization code with PKCE                  | Accepted; amended by 0098, 0212, 0276   |
| [0098](0098-oauth-discovery-and-client-proof.md)       | OAuth metadata discovery and client authentication methods            | Accepted (amends 0094); amended by 0276 |
| [0276](0276-an-application-introduces-itself.md)       | An application introduces itself, from a host an administrator allows | Accepted (amends 0094, 0098)            |
| [0178](0178-a-token-makes-nothing-that-outlives-it.md) | Tokens cannot manage automations or webhooks                          | Accepted (amends 0151)                  |
| [0269](0269-accounts-for-programs.md)                  | An account a program acts as, and nobody signs in to                  | Accepted (amends 0079, 0126, 0131)      |
| [0212](0212-connectors-live-beside-the-product.md)     | Connectors for automation services kept in the repository             | Accepted (amends 0094)                  |

## Automations, jobs, and realtime

| #                                                            | Decision                                                    | Status                                                    |
| ------------------------------------------------------------ | ----------------------------------------------------------- | --------------------------------------------------------- |
| [0008](0008-graphile-worker.md)                              | graphile-worker for events and jobs                         | Accepted; amended by 0115, 0170                           |
| [0049](0049-realtime-gaps.md)                                | Realtime gap recovery and heartbeat                         | Accepted (completes 0009); amended by 0103, 0193          |
| [0099](0099-scripts-in-automations.md)                       | Sandboxed scripts in automations                            | Accepted; amended by 0101, 0179                           |
| [0101](0101-a-script-calls-an-address.md)                    | Outbound calls from scripts, with secrets kept out of reach | Accepted (amends 0099); amended by 0223, 0288             |
| [0223](0223-a-call-carries-a-secret.md)                      | A call of an automation may carry a secret of its own       | Accepted (amends 0101); amended by 0244                   |
| [0244](0244-the-trail-keeps-an-address-without-its-end.md)   | An address on the change trail, without what follows its ?  | Accepted (amends 0223); amended by 0250                   |
| [0250](0250-every-address-on-the-trail.md)                   | A file's address and a chat's, on the change trail          | Accepted (amends 0244)                                    |
| [0113](0113-a-socket-hears-what-its-account-may-read-now.md) | WebSocket permissions re-checked while connected            | Accepted                                                  |
| [0115](0115-a-burst-of-runs-waits-its-turn.md)               | Queueing of automation bursts                               | Accepted (amends 0008); amended by 0132, 0249, 0268, 0278 |
| [0249](0249-an-automation-calls-another-or-answers.md)       | An automation calls another, or answers its caller          | Accepted (amends 0115)                                    |
| [0268](0268-a-call-nobody-took-is-made-again.md)             | A call of an automation nobody took is made again           | Accepted (amends 0115); amended by 0278, 0282             |
| [0278](0278-an-automation-waits.md)                          | An automation leaves the rest of its run for later          | Accepted (amends 0115, 0267, 0268); amended by 0282, 0285 |
| [0282](0282-a-calls-answer-goes-to-the-actions-after-it.md)  | What a call is answered goes to the actions after it        | Accepted (amends 0268, 0278)                              |
| [0284](0284-an-automation-goes-on-after-a-failure.md)        | An automation goes on after an action that failed           | Accepted                                                  |
| [0285](0285-a-wait-ends-when-its-row-is-ready.md)            | A wait ends when its row meets a condition                  | Accepted (amends 0278)                                    |
| [0286](0286-a-failed-run-goes-on-from-where-it-stopped.md)   | A run that failed goes on from where it stopped             | Accepted                                                  |
| [0287](0287-a-former-secret-signs-a-while.md)                | A webhook's former secret signs a while beside the new one  | Accepted (amends 0207)                                    |
| [0288](0288-a-call-proves-its-sender.md)                     | A call to an automation's address proves who sends it       | Accepted (amends 0101)                                    |
| [0289](0289-an-automation-links-rows.md)                     | An automation links rows, and names the one it makes        | Accepted (extends 0282)                                   |
| [0290](0290-an-absent-author-is-told.md)                     | An absent author is told to whoever may take over           | Accepted (extends 0075)                                   |
| [0305](0305-an-automation-watches-a-figure.md)               | An automation starts as a figure passes a value             | Accepted (extends 0278)                                   |
| [0307](0307-an-automation-sends-a-dashboard.md)              | An automation sends a dashboard's figures                   | Accepted (extends 0267)                                   |
| [0308](0308-an-answer-is-corrected-by-whoever-sent-it.md)    | An answer is corrected by whoever sent it                   | Accepted (extends 0247)                                   |
| [0309](0309-a-dashboard-is-sent-by-its-filters.md)           | A dashboard is sent by its filters                          | Accepted (extends 0307)                                   |
| [0291](0291-the-places-of-a-form.md)                         | A form takes so many answers, or one from each person       | Accepted (extends 0261)                                   |
| [0292](0292-a-form-in-steps.md)                              | A form is parted in sections, and asked by steps            | Accepted                                                  |
| [0293](0293-a-form-ends-as-it-was-answered.md)               | A form ends as it was answered                              | Accepted                                                  |
| [0168](0168-a-jobs-run-holds-what-it-makes.md)               | Fencing of background job runs                              | Accepted (amends 0149); amended by 0242                   |
| [0242](0242-an-interrupted-job-goes-on.md)                   | An interrupted job goes on by itself                        | Accepted (amends 0168)                                    |
| [0170](0170-a-stopped-process-lets-go-of-its-jobs.md)        | Job recovery after a process crash                          | Accepted (amends 0008)                                    |
| [0193](0193-a-first-subscription-asks-what-it-missed.md)     | Missed changes detected on first subscription               | Accepted (amends 0049)                                    |
| [0220](0220-a-mail-nobody-waits-for-is-queued.md)            | Mail nobody waits for sent by the queue, and tried again    | Accepted (amends 0123, 0125)                              |

## Import, export, and backup

| #                                                            | Decision                                                  | Status                                                     |
| ------------------------------------------------------------ | --------------------------------------------------------- | ---------------------------------------------------------- |
| [0025](0025-isolated-xlsx-parsing.md)                        | XLSX parsing in an isolated worker                        | Accepted; amended by 0183, 0203                            |
| [0037](0037-airtable-import.md)                              | Airtable import through its Web API                       | Accepted; amended by 0312                                  |
| [0312](0312-an-airtable-base-brings-its-files.md)            | An Airtable base brings its files                         | Accepted (amends 0037)                                     |
| [0039](0039-snapshot-archives.md)                            | Base snapshots as ZIP archives, with files and members    | Accepted; amended by 0108                                  |
| [0064](0064-imports-read-as-they-are-written.md)             | Streaming imports                                         | Accepted; amended by 0188, 0226                            |
| [0065](0065-table-copies-in-sql.md)                          | Table copies executed in SQL                              | Accepted; amended by 0117, 0271, 0280                      |
| [0271](0271-a-table-copied-to-another-base.md)               | A table copied into another base, its links as text       | Accepted (amends 0065); amended by 0280                    |
| [0280](0280-a-tables-copy-keeps-its-files.md)                | A table's copy has its own copies of the files            | Accepted (amends 0065, 0271, 0272)                         |
| [0076](0076-snapshot-rows-as-lines.md)                       | Streaming base snapshots that preserve row numbers        | Accepted (extends 0039); amended by 0117                   |
| [0077](0077-restore-points.md)                               | Restore points                                            | Accepted (extends 0076); amended by 0108, 0117, 0181, 0263 |
| [0078](0078-workbook-as-a-base.md)                           | Workbook import: one table per sheet, with type inference | Accepted (extends 0064); amended by 0192                   |
| [0108](0108-a-snapshot-carries-dashboards.md)                | Dashboards included in base snapshots                     | Accepted (amends 0039, 0077); amended by 0122              |
| [0117](0117-a-copy-keeps-its-rows-state.md)                  | Copies and restores preserve dates and statuses           | Accepted (amends 0065, 0076, 0077); amended by 0122, 0167  |
| [0122](0122-a-copy-keeps-its-rows-comments.md)               | Copies and restores preserve comments                     | Accepted (amends 0108, 0117)                               |
| [0149](0149-an-import-taken-up-where-it-stopped.md)          | Resumable imports                                         | Accepted; amended by 0168, 0169, 0236                      |
| [0156](0156-a-views-file-holds-the-page.md)                  | View exports match the settings on screen                 | Accepted (amends 0153)                                     |
| [0160](0160-a-backup-holds-the-whole-database.md)            | Full database backup, restorable without a superuser      | Accepted; amended by 0197                                  |
| [0169](0169-an-imports-file-is-kept-while-it-may-be-read.md) | Import files retained while in use                        | Accepted (amends 0149)                                     |
| [0181](0181-groups-come-back-while-still-in-the-base.md)     | Restore points restore group access                       | Accepted (amends 0077)                                     |
| [0263](0263-a-base-keeps-itself.md)                          | A base may make its restore points by itself              | Accepted (amends 0077)                                     |
| [0183](0183-an-archive-is-counted-as-it-inflates.md)         | Decompression limits and bounded parsing concurrency      | Accepted (amends 0025)                                     |
| [0203](0203-a-file-is-read-in-a-process-of-its-own.md)       | Uploaded files parsed in a confined child process         | Accepted (amends 0025)                                     |
| [0188](0188-an-import-reads-a-file-from-a-link.md)           | Import from a URL                                         | Accepted (amends 0064, 0125); amended by 0192, 0226, 0227  |
| [0192](0192-a-share-link-is-read-as-its-file.md)             | Import from file-sharing links, workbooks included        | Accepted (amends 0078, 0188); amended by 0226, 0227        |
| [0226](0226-a-calendar-is-read-as-rows.md)                   | Import from calendar files, a row per date                | Accepted (amends 0064, 0188, 0192)                         |
| [0227](0227-a-table-follows-an-address.md)                   | Tables kept up to date from a URL by an automation        | Accepted (amends 0188, 0192)                               |
| [0197](0197-the-instance-makes-its-own-backups.md)           | Built-in scheduled backups                                | Accepted (amends 0160); amended by 0251                    |
| [0251](0251-backups-without-a-container.md)                  | The backup service runs without a container               | Accepted (amends 0239, 0197)                               |
| [0236](0236-an-import-into-a-clients-table-taken-up.md)      | Resumable imports into client tables                      | Accepted (amends 0149)                                     |

## Sharing

| #                                                           | Decision                                                    | Status                                          |
| ----------------------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------- |
| [0062](0062-files-on-public-forms.md)                       | File uploads on public forms                                | Accepted                                        |
| [0067](0067-embed-shared-views.md)                          | Embedding shared views and forms                            | Accepted                                        |
| [0068](0068-map-tiles.md)                                   | Operator-configured map tile server                         | Accepted                                        |
| [0153](0153-a-view-printed.md)                              | Printable views                                             | Accepted; amended by 0156                       |
| [0259](0259-a-public-link-changes-and-keeps-its-address.md) | A public link changes, and keeps its address                | Accepted (extends 0043, 0131, 0245)             |
| [0261](0261-a-public-link-for-signed-in-people.md)          | A public link may be for signed-in people only              | Accepted (extends 0043, 0254, 0259)             |
| [0262](0262-a-form-asks-for-rows-of-another-table.md)       | A form asks for rows of another table                       | Accepted (extends 0043, 0198, 0211)             |
| [0265](0265-a-public-link-of-a-dashboard.md)                | A public link of a dashboard gives its figures, and no row  | Accepted (extends 0035, 0198, 0253, 0261)       |
| [0266](0266-a-link-that-completes-a-row.md)                 | A link opens one row in a form, and its answer completes it | Accepted (extends 0043, 0062, 0103, 0198, 0262) |
| [0267](0267-an-automation-sends-each-row-its-link.md)       | An automation makes the link that completes its row         | Accepted (extends 0198, 0266); amended by 0278  |

## User interface

| #                                                     | Decision                                                            | Status                                                      |
| ----------------------------------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------- |
| [0011](0011-vite-spa.md)                              | Vite single-page app served by the API                              | Accepted                                                    |
| [0012](0012-react-aria-and-dom-grid.md)               | React Aria Components and a DOM-based grid                          | Accepted; amended by 0045 and 0102                          |
| [0013](0013-lingui-and-error-codes.md)                | Lingui for translation; stable error codes                          | Accepted; source language superseded by 0041                |
| [0041](0041-english-source-locale.md)                 | English as the source language, French through PO files and Weblate | Accepted (supersedes 0013 source); amended by 0216 and 0219 |
| [0216](0216-more-interface-languages.md)              | More interface languages, each kept complete                        | Accepted (amends 0041); amended by 0225                     |
| [0225](0225-mail-texts-in-each-language.md)           | Mail signatures and invitation notes in each language               | Accepted (amends 0072, 0216)                                |
| [0219](0219-mail-in-its-readers-language.md)          | Mail in the language its reader reads the app in                    | Accepted (amends 0041); amended by 0241                     |
| [0241](0241-the-language-follows-the-account.md)      | The language follows the account                                    | Accepted (amends 0219)                                      |
| [0275](0275-a-week-starts-where-the-instance-says.md) | A week starts on the day the instance says                          | Accepted                                                    |
| [0274](0274-the-last-change-of-chosen-fields.md)      | When, and by whom, chosen fields of a row last changed              | Accepted                                                    |
| [0273](0273-an-instance-has-a-time-zone.md)           | The zone an instance tells the time in, where nobody's browser does | Accepted (amends 0233, 0254)                                |
| [0045](0045-cell-editors-and-exact-numbers.md)        | Cell editors on React Aria; exact numbers edited as text            | Accepted (amends 0012)                                      |
| [0191](0191-long-work-is-a-page.md)                   | Long-running tasks as pages instead of dialogs                      | Accepted                                                    |
| [0217](0217-a-view-paints-cells-by-rules.md)          | A view paints cells by rules                                        | Accepted                                                    |
| [0240](0240-extensions-an-operator-installs.md)       | Extensions an operator installs, framed on a dashboard              | Accepted                                                    |

## Observability and limits

| #                                                      | Decision                                                    | Status                                                                                  |
| ------------------------------------------------------ | ----------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [0018](0018-observability.md)                          | Logging, Prometheus metrics, OpenTelemetry off by default   | Accepted; amended by 0092; amended by 0097                                              |
| [0056](0056-siem-webhook.md)                           | SIEM webhook for authentication events                      | Accepted; amended by 0175, 0207                                                         |
| [0084](0084-syslog-over-tls.md)                        | Syslog export of sign-in events over TLS                    | Accepted (extends 0056); amended by 0105, 0175                                          |
| [0092](0092-notifications-from-administration.md)      | Notification channels configured by administrators          | Accepted (amends 0018 and 0050); amended by 0125                                        |
| [0105](0105-syslog-collector-set-in-administration.md) | Syslog collector configured in the UI                       | Accepted (amends 0084)                                                                  |
| [0123](0123-person-notification-preferences.md)        | Per-user notification preferences and channels              | Accepted; amended by 0220                                                               |
| [0132](0132-a-single-catalogue-of-limits.md)           | Central catalog of limits                                   | Accepted (amends 0009, 0043, 0044, 0069, 0110, 0115); amended by 0136, 0155, 0159, 0161 |
| [0155](0155-limits-keep-their-codes.md)                | Specific error codes per limit                              | Accepted (amends 0131, 0132)                                                            |
| [0161](0161-limits-as-built.md)                        | Limits as implemented; in-memory fallback for rate limiting | Accepted (amends 0017, 0110, 0132, 0140)                                                |
| [0175](0175-sign-in-events-leave-from-their-trail.md)  | Sign-in event export driven by the sign-in log              | Accepted (amends 0056, 0084, 0125)                                                      |
| [0202](0202-what-an-error-store-is-told.md)            | What an operator's error store is told                      | Accepted (extends 0087)                                                                 |
