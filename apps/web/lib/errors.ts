/**
 * What a failure says to people (ADR 0013). The API sends a stable code
 * and, sometimes, a detail such as a field name; this file holds the
 * message of every code. The English text of a failure is never read.
 */
import {
  ERRORS,
  isErrorCode,
  REMOVED_FIELD,
  type ErrorCode,
} from "@tableurdb/core";
import { msg } from "@lingui/core/macro";
import type { MessageDescriptor } from "@lingui/core";
import { useLingui } from "@lingui/react";
import { TRPCClientError } from "@trpc/client";
import { useCallback } from "react";
import { knownText } from "./known-text";
import { SaidNoFault } from "./no-fault";
import { Unreached } from "./reach";

const ERROR_MESSAGES: Record<ErrorCode, MessageDescriptor> = {
  invalid_credentials: msg`Invalid email or password`,
  invalid_code: msg`This code is wrong, has expired or was already used`,
  webauthn_rejected: msg`The passkey was not accepted`,
  challenge_expired: msg`Too much time, or too many tries: start again`,
  sso_refused: msg`Your organization's sign-in was not accepted here. Ask an administrator to look at the sign-in trail.`,
  sso_unavailable: msg`Your organization's sign-in does not answer. Try again in a moment, and tell an administrator if it lasts.`,
  sso_cancelled: msg`The sign-in stopped at your organization: it was cancelled there, or you are not given access to this application.`,
  sso_client_refused: msg`Your organization's sign-in does not accept this application. Ask an administrator to check its client ID, its secret and its address at the identity provider.`,
  sso_answer_invalid: msg`Your organization's sign-in answered, but its answer could not be verified. Ask an administrator to check the provider's certificate and issuer, and the time on both servers.`,
  sso_address_unproved: msg`Your organization's sign-in does not say that your email address is verified. Ask an administrator to have it say so, or to trust its addresses here.`,
  sso_address_invalid: msg`The email address your identity provider gives is one no account can have here. Change it there to your mailbox's address if you can, or ask an administrator.`,
  sso_account_linked: msg`The account with your address is linked to another identity of your organization. Ask an administrator to unlink its single sign-on.`,
  github_not_member: msg`GitHub does not show you as a member of the organization this instance asks for. Check that you accepted its invitation, and that it approved this application.`,
  github_address_unverified: msg`GitHub does not give a verified main address for your account. Verify it at GitHub, then sign in again and let this application read your addresses.`,
  access_denied: msg`Access denied`,
  view_linked: msg`A public link or an automation shows this view, or a dashboard of its rows: only someone who sees the whole table, and those its form offers rows of, and may make public links can change its filter, its hidden fields or its form`,
  view_fed: msg`Someone else's calendar feed reads this view: only someone who sees the whole table and may export it can change its filter, its dates or its titles`,
  dashboard_sent: msg`Someone else's automation sends these figures: only someone who sees all the rows and fields they are of, and may export them, can change what they count`,
  dashboard_linked: msg`This dashboard has a public link someone else made: only someone who sees the whole base and may make public links can change its widgets or its filters`,
  view_limits: msg`Some members are limited to this view: only someone who manages the table's members can change its filter or its hidden fields, delete it or restore it`,
  acting_as: msg`Stop acting as this person before using Administration`,
  acting_no_job: msg`Stop acting as this person before starting this: it would run with your own rights`,
  acting_signs_nothing: msg`A signature is its signer's own: the person signs it themselves`,
  acting_gives_no_role: msg`Acting as this person gives you no role of your own: stop acting, then give yourself one in Administration, where the base's owners are told`,
  cannot_act_as: msg`You cannot act as this person`,
  already_acting: msg`Stop acting as the other person first`,
  mfa_enrollment_required: msg`Turn on a second factor in your settings`,
  account_disabled: msg`This account is disabled`,
  program_account: msg`This account or address is a program’s: nobody signs in to it, it receives no mail, owns nothing and holds no role of Administration.`,
  account_locked: msg`This account is locked after too many failed attempts. Try again later, or ask an administrator to unlock it.`,
  too_many_attempts: msg`Too many attempts at once. Wait a moment, then try again.`,
  rate_limited: msg`Too many requests came from your network in the last minute. Wait a moment, then try again.`,
  fresh_sign_in_required: msg`Sign out, sign in again, and do this within ten minutes: your sign-in is the proof it asks for.`,
  step_up_required: msg`Confirm your password or second factor again to continue`,
  signup_closed: msg`Sign-up is not open for this address`,
  signup_domain_not_allowed: msg`Sign-up is open only to your organization's addresses`,
  signup_needs_mail: msg`This instance sends no email, so it cannot confirm your address. Ask an administrator for an account, or use the invitation link you were sent.`,
  invalid_signup_link: msg`This link no longer works: create an account again`,
  password_too_short: msg`Password too short. Minimum length`,
  password_unchanged: msg`This is the password you have now. Choose another.`,
  password_too_common: msg`This password is too easy to guess: it is a common one, your email address, or this instance's name. Choose another.`,
  invalid_reset_link: msg`This link no longer works: ask for a new one`,
  password_reset_disabled: msg`Ask an administrator to reset your password`,
  sso_account: msg`This account signs in through your organization's sign-in: it has no password here`,
  token_lifetime_too_long: msg`Too long for this instance. Most days allowed`,
  api_tokens_restricted: msg`On this instance, only administrators create API tokens`,
  install_token_required: msg`The first account needs the install token: whoever runs this instance asks for it with the command tableurdb install-token`,
  install_token_invalid: msg`This install token is wrong, was used already, or is more than an hour old`,
  token_cannot_delete: msg`This API token may not delete rows`,
  base_creation_restricted: msg`On this instance, only administrators create bases`,
  invitation_domain_not_allowed: msg`On this instance, people are invited only with your organization's addresses`,
  instance_maintenance: msg`The instance is under maintenance. Try again later.`,
  database_unreachable: msg`The instance cannot reach its database: nothing was done. Try again in a moment.`,
  database_busy: msg`The instance's database is busy with another change: nothing was done. Try again in a moment.`,
  database_full: msg`The instance's database has no room left: nothing was saved. Tell its administrator.`,
  instance_storage_full: msg`The instance has no room left for files: nothing was saved. Tell its administrator.`,
  storage_unavailable: msg`The instance cannot reach its file storage right now. Try again in a moment.`,
  sealed_unreadable: msg`The instance no longer holds the key that sealed this secret. Its administrator can put that key back, or have the secret given again.`,
  uploads_busy: msg`Too many files are being sent right now. Try again in a moment.`,
  imports_busy: msg`Too many files are being read right now. Try again in a moment.`,
  read_timeout: msg`This request took too long. Try again in a moment.`,
  reads_busy: msg`Too much is being read right now. Try again in a moment.`,
  request_closed: msg`The request was stopped before its answer. Try again.`,
  page_too_large: msg`This page holds too much to read at once. Show fewer rows or fields.`,
  unknown_account: msg`No account with this email`,
  account_already_exists: msg`This account already exists`,
  invalid_account: msg`This cannot be done to this account`,
  account_out_of_reach: msg`This account holds a role of Administration: only an administrator can do this`,
  administrator_address: msg`On this instance, whoever has this address is an administrator: only an administrator can give it to an account`,
  address_listed: msg`This account’s address is named in ADMIN_EMAILS: left free, it would make an administrator of whoever signs up with it. Whoever runs this instance takes it out of there first.`,
  address_kept: msg`The address of this account is not changed here: ask an administrator`,
  invalid_invitation: msg`This invitation does not exist or has expired`,
  invalid_origin: msg`Passkeys need a hostname in PUBLIC_URL (a DNS name or localhost), not an IP address. Open TableurDB at that address, or use a TOTP app.`,
  invalid_totp_secret: msg`Invalid TOTP secret`,
  admin_token_scope: msg`This token does not have the scope the request asks for`,
  admin_token_setting: msg`This setting is changed in Administration, not with a token`,
  email_otp_invalid: msg`This code is wrong, or works no longer`,
  email_otp_rate_limited: msg`A code was sent a moment ago: wait a minute before asking for another`,
  email_otp_hour_limit: msg`Too many codes were sent to your address within the hour: no other is for now. Sign in with a backup code, or ask again later.`,
  email_otp_not_sent: msg`The code could not be sent: try again in a minute, or use a backup code`,
  email_factor_administrator: msg`With a role of Administration, the second factor is an authenticator app or a passkey, not a code by email`,

  unknown_base: msg`Base not found`,
  unknown_table: msg`Table not found`,
  unknown_folder: msg`Folder not found`,
  folder_already_exists: msg`A folder already has this name`,
  unknown_row_template: msg`This row template no longer exists`,
  row_template_already_exists: msg`A row template already has this name`,
  too_many_row_templates: msg`This table has as many row templates as it can hold: delete one first`,
  proposal_field: msg`A change of this field cannot be proposed: it is computed, a link or a file`,
  proposal_empty: msg`This proposes nothing: the row already holds these values`,
  too_many_proposals: msg`Too many proposed changes wait on this row: one of them must be answered first`,
  too_many_followers: msg`As many people as can already follow this row`,
  proposal_decided: msg`This proposed change was already answered`,
  folder_wrong_base: msg`That folder is not in this base`,
  unknown_view: msg`View not found`,
  unknown_column: msg`Unknown field`,
  unknown_dashboard: msg`Dashboard not found`,
  dashboard_filter_gone: msg`What this automation chooses in the dashboard's filters is gone, or you are not shown it: choose again in “Read a dashboard”`,
  dashboard_already_exists: msg`A dashboard already has this name`,
  unknown_group: msg`Group not found`,
  unknown_workspace: msg`Workspace not found`,
  workspace_has_bases: msg`Move the bases of this workspace first, or delete them permanently: those in the trash count too`,
  workspace_keeps_owner: msg`A workspace keeps at least one owner`,
  group_already_exists: msg`A group already has this name`,
  group_provisioned: msg`This group is kept by the identity provider`,
  unknown_widget: msg`Widget not found`,
  unknown_extension: msg`This extension is not installed on this instance`,
  public_links_disabled: msg`Public links are turned off on this instance`,
  share_locked: msg`This link is locked after too many wrong passwords. Try again later.`,
  share_password_required: msg`On this instance, a public link needs a password`,
  share_sign_in_required: msg`On this instance, a public link is for signed-in people only`,
  share_signed_out: msg`Sign in to open this link`,
  share_password_asked: msg`This link asks for its password, set or changed since you opened it`,
  invalid_embed_origin: msg`A site that embeds a link is an address starting with https://, with no path and no wildcard: 20 at most`,
  unknown_share: msg`Share not found`,
  form_asks_all: msg`This form asks every field of its table, those added later too. Choose its fields first: an automation's links ask nothing else.`,
  form_closed: msg`This form takes no answers at this time`,
  form_full: msg`This form has all the answers it takes`,
  form_answered: msg`You have already answered this form: it takes one answer from each person`,
  answer_settled: msg`Your answer was saved, and can no longer be corrected here`,
  form_field_hidden: msg`This form no longer asks for one of your answers: it would be lost. Look at the form again, then send it.`,
  unknown_template: msg`Unknown template`,
  table_already_exists: msg`A table already has this name`,
  column_already_exists: msg`A field has this name, or had it before it was deleted`,
  column_in_use: msg`Field used by`,
  column_in_use_elsewhere: msg`A field of a table you do not read uses it`,
  column_is_read_only: msg`This field is read-only`,
  duplicate_column: msg`This field appears twice`,
  field_not_followed: msg`The last change of this field is not kept: its values come from elsewhere than the row`,
  duplicate_values: msg`Duplicate values prevent uniqueness`,
  value_duplicate: msg`Another row already holds this value, in a field of unique values`,
  unique_value_too_long: msg`This text is too long for a field of unique values`,
  key_not_unique: msg`Rows are matched on a field of unique values only`,
  key_shared: msg`Several rows hold this value: none was changed`,
  key_too_many_rows: msg`This table holds too many rows for an import to match them by a field (100,000 at most)`,
  no_columns: msg`No fields`,
  no_tables: msg`Add at least one table before exporting`,
  invalid_column: msg`Invalid field`,
  invalid_column_name: msg`Invalid field name`,
  invalid_table_name: msg`Invalid table name`,
  invalid_identifier: msg`Invalid identifier`,
  invalid_column_count: msg`Invalid number of fields`,
  invalid_conversion: msg`This conversion is not possible`,
  invalid_time_zone: msg`This time zone is not one`,
  conversion_needs_time_zone: msg`This conversion needs a time zone`,
  conversion_too_large: msg`This table is too large to convert at once: try again`,
  table_converting: msg`This table is read-only while one of its fields is converted`,
  field_changed: msg`This field has just changed: nothing was written, read it again`,
  primary_field_needed: msg`A table needs a field that can name its rows: create or choose another one first`,
  invalid_default: msg`Invalid default value`,
  invalid_option: msg`Invalid option`,
  options_closed: msg`This list takes no new options`,
  too_many_options: msg`This list has no room for more options`,
  invalid_order: msg`Invalid order`,
  invalid_owner: msg`A base must keep at least one owner whose account is not disabled`,
  unknown_role: msg`This role no longer exists`,
  role_name_taken: msg`A role already has this name`,
  role_in_use: msg`Someone holds this role, or an invitation waits with it: give them another role first`,
  invalid_permissions: msg`A role reads rows, and gives only the permissions listed`,
  role_beyond_reach: msg`You can give only a role that gives no more than yours`,
  owner_never_ends: msg`An owner's role does not end: a base keeps an owner`,
  administrator_never_ends: msg`An administrator's role does not end: the instance keeps its administrators`,
  end_in_past: msg`Choose a day to come`,
  role_not_given: msg`They hold no role of their own here`,
  review_empty: msg`Nothing in what you chose holds a role to review`,
  review_too_large: msg`Too many roles for one review: choose fewer bases`,
  review_closed: msg`This review is closed: nothing is answered after`,
  review_repeated: msg`This review has started again: set the pace on the latest one`,
  review_own_role: msg`Your own role is reviewed by someone else`,
  review_line_changed: msg`This role changed or went since the review began: there is nothing to answer`,
  rule_binds_no_manager: msg`Whoever manages this table sets its rules: no rule narrows them`,
  key_column_shown: msg`A column of the key stays visible, because a row's id is that key. Show it, to read or to write, on every row`,
  no_base_role: msg`They hold no role of their own on this base: a group gives it, or they have left`,
  rule_needs_table_role: msg`A rule narrows only a role given on this table. Give them a role here, and none on the base, which gives them the whole table`,
  invalid_relation: msg`Invalid link`,
  invalid_link_selection: msg`Pick a shared view of the linked table`,
  airtable_unauthorized: msg`Airtable refuses this token: it needs data.records:read and schema.bases:read on this base`,
  airtable_base_not_found: msg`Airtable cannot find this base, or the token has no access to it`,
  airtable_failed: msg`Airtable did not answer: try again later`,
  link_offered: msg`A form with a public link offers the rows this field takes: only someone who sees the whole of the table they are in, and may make public links to it, can change which`,
  link_outside_selection: msg`This row is not among those this field offers: pick one from the list`,
  row_outside_selection: msg`The linked table’s own field takes only some rows, and this row is not one of them`,
  invalid_restore: msg`Cannot restore: restore the table or fields it depends on first`,
  invalid_view: msg`Invalid view`,
  invalid_unit: msg`Invalid unit`,

  invalid_formula: msg`Invalid formula`,
  formula_column_is_computed: msg`This field is computed`,
  formula_too_large: msg`Formula too long`,
  circular_formula: msg`Circular formula: it depends on itself`,
  unknown_field: msg`Unknown field`,
  unknown_function: msg`Unknown function`,
  invalid_arguments: msg`Invalid arguments for`,
  unexpected_character: msg`Unexpected character`,
  unexpected_end_of_formula: msg`Incomplete formula`,
  missing_closing_parenthesis: msg`Missing closing parenthesis`,
  unterminated_field_reference: msg`Unclosed field reference`,
  unterminated_string: msg`Unclosed text: a quote is missing`,

  unknown_row: msg`No row`,
  // Said of whatever is asked of and no longer there, a row most often.
  no_row: msg`Not found: it may have been deleted`,
  unknown_webhook: msg`This webhook no longer exists`,
  row_locked: msg`Row locked`,
  state_holds_rows: msg`Rows of this client table would be shown sealed with no seal: a state that holds them cannot start to seal, nor can they be moved into one, and the first state cannot seal. Move them through a step that seals them`,
  row_outside_rule: msg`This change would put the row outside what you can reach`,
  field_in_rule: msg`A rule that applies to you reads this field: someone it does not limit changes how it is worked out`,
  field_in_shared_filter: msg`Someone else's public link, calendar feed, dashboard, webhook, button or automation shows this field or filters on it: only someone who reads all it would hold, and may share it, can change how it is worked out or bring it back`,
  primary_field_held: msg`The primary field names this table's rows wherever they are linked: only someone who reads all of the field that would take its place, and may share it where someone else shares those names, can change it`,
  four_eyes: msg`Someone other than whoever took the last step must take this one`,
  circuit_changed: msg`The table's status circuit changed while it was being copied. Try again`,
  state_gone: msg`Rows are in a state their table's status circuit no longer has: they cannot be copied. Open the circuit, say where they go, and save it`,
  four_eyes_copied: msg`This row was copied, and the copy does not say who took its last step. Take it back, then through its steps again`,
  meaning_required: msg`Say what the signature commits you to`,
  signature_in_app: msg`Sign this step in the application: a token cannot sign`,
  copy_under_rules: msg`Your field or row rules on this table hide part of it: copy it without its rows`,
  changes_under_rules: msg`Row rules apply to you on this table: its changes are not told, read it whole`,
  changes_lost: msg`What changed since can no longer be told: start again from the whole table`,
  invalid_place: msg`A row cannot be placed next to itself`,
  reason_required: msg`A reason is required`,
  already_member: msg`You already have a role on this base: open it as its member`,
  not_a_member: msg`This person is not a member of this base: invite them`,
  value_required: msg`A value is required`,
  unknown_attribute: msg`This attribute is not one the instance knows`,
  attribute_exists: msg`Another attribute already has this name`,
  attribute_field_taken: msg`Another attribute already takes its value from this field`,
  attribute_provisioned: msg`Your identity provider sends this value: change it there`,
  invalid_reason: msg`Invalid reason`,
  invalid_cell: msg`Invalid value`,
  invalid_value: msg`Invalid value for`,
  value_too_long: msg`Too long for its field. Most characters allowed`,
  ambiguous_number: msg`This number reads two ways: say which decimal separator it uses`,
  ambiguous_point: msg`With a comma for decimals, a point here reads two ways: write it 1234 or 1,234`,
  ambiguous_person: msg`Two people share this name: choose the one you mean in the list`,
  ambiguous_date: msg`This date reads two ways: write it YYYY-MM-DD, or set the field's date format`,
  invalid_number: msg`Invalid number`,
  value_out_of_range: msg`Outside the values this field takes`,
  row_check_failed: msg`A rule of this table refuses the row`,
  row_check_in_use: msg`This change would undo a rule of the table’s rows, which reads this field`,
  row_check_invalid: msg`A rule reads true or false, from fields its row stores: not a link, what is read through one, nor today’s date`,
  value_mismatch: msg`Not in the form this field takes`,
  invalid_link: msg`Invalid link`,
  invalid_link_count: msg`This link takes only one row`,
  invalid_attachment: msg`A file could not be attached. Add it again.`,
  attachment_type_refused: msg`That file type is not allowed on this instance.`,
  file_not_taken: msg`This field does not take that kind of file.`,
  attachment_empty: msg`This file is empty.`,
  base_storage_full: msg`This file would take the base past the storage an administrator allows: remove files it no longer needs, or ask an administrator`,
  account_storage_full: msg`This file would take your files past the storage an administrator allows: remove files you no longer need, or ask an administrator`,
  snapshot_storage_full: msg`The base's files would take it, or your files, past the storage an administrator allows: a restore, a copy or a base brought from a file counts its files as sent by whoever makes it. Ask an administrator to raise the quota in Limits and usage`,
  invalid_comment: msg`Invalid comment`,
  invalid_status: msg`Status change refused`,
  invalid_row_id: msg`Invalid row identifier`,
  invalid_record_id: msg`Invalid record identifier`,
  invalid_idempotency_key: msg`Idempotency-Key takes 1 to 255 visible ASCII characters`,
  idempotency_key_reused: msg`Idempotency-Key already used for another request`,
  creation_unsettled: msg`The same creation is being written, or its database has not said whether it was: try again, or look in the table`,

  invalid_query: msg`Invalid query`,
  invalid_filter: msg`Invalid filter`,
  invalid_group: msg`Invalid grouping`,
  invalid_aggregate: msg`Invalid aggregate`,
  invalid_limit: msg`Invalid limit`,
  invalid_certificate: msg`This text is not a whole certificate: paste everything from BEGIN CERTIFICATE to END CERTIFICATE, those two lines included`,
  invalid_offset: msg`Invalid position`,
  invalid_body: msg`Invalid request body`,

  invalid_csv: msg`Invalid CSV file: check the headers and values`,
  people_file_columns: msg`The first line of the file must name the columns email and name`,
  people_file_too_long: msg`This file is too long: at most 200 people in one file`,
  invalid_import: msg`This file could not be read: it may be damaged or cut short. Open it, save it again as CSV or Excel (.xlsx), then try again`,
  import_format_unknown: msg`This kind of file is not imported: use a CSV, TSV, JSON, Excel (.xlsx), or calendar (.ics) file`,
  import_old_excel: msg`This Excel file is of the older format (.xls), or has a password. Save it as .xlsx, without a password`,
  import_file_empty: msg`Nothing to import: this file holds no header row`,
  import_encoding: msg`The text of this file is not in an encoding read here. Save it as “CSV UTF-8”`,
  import_quote_open: msg`A quotation mark is opened in this file and never closed`,
  import_too_many_columns: msg`This file has too many columns`,
  import_line_too_long: msg`A line of this file has more cells than there are columns`,
  import_json_invalid: msg`This JSON file is badly written or cut short`,
  import_json_shape: msg`This JSON file is not a list of records: give a list of objects, alone or under “records” or “rows”`,
  import_too_many_sheets: msg`This workbook has too many sheets`,
  invalid_mapping: msg`Invalid column mapping`,
  unknown_import: msg`Import expired: drop the file again`,
  event_without_date: msg`This event has no date`,
  figure_without_date: msg`The field this figure is dated by no longer holds dates`,
  event_date_wrong: msg`This event has a date or a time that does not exist`,
  event_rule_unread: msg`This event repeats by a rule that an import cannot follow`,
  import_file_gone: msg`The file of this import is no longer kept. Drop it again, without the lines this import had already added, if any`,
  import_lines_unsure: msg`This import stopped as the database wrote some of its lines: they may be in the table or not`,
  import_column_gone: msg`The file no longer has a column the automation reads`,
  import_all_refused: msg`Every line of the file was refused`,
  import_still_running: msg`The import before this one is not finished`,
  invalid_snapshot: msg`Unreadable base file`,
  unknown_snapshot: msg`Unknown import`,
  too_large_snapshot: msg`File too large (2 GiB at most, 32 GiB once unpacked)`,
  snapshot_too_many_tables: msg`A base of more than 100 tables cannot be copied or exported`,
  too_many_rows: msg`Too many rows (100,000 at most)`,
  snapshot_too_many_rows: msg`This base has more rows than this instance puts in one base file`,
  snapshot_row_too_large: msg`A row holds too much text or too many links for a base file or a restore point (4 MiB at most)`,
  restore_points_full: msg`This base keeps as many restore points as it may: delete one to make another`,
  unknown_restore_point: msg`This restore point no longer exists`,
  export_too_large: msg`This view has more rows than this instance exports at once: filter it first`,
  export_xlsx_rows: msg`An XLSX file holds about a million rows at most: export this view as CSV, or filter it first`,
  print_too_large: msg`This view has more rows than one print holds: filter it, or export it`,
  export_no_files: msg`No row of this view holds a file you can read`,
  export_files_too_large: msg`These files are too many or too heavy for one archive (2 GiB, 50,000 files at most): filter the view first`,
  export_no_columns: msg`There is no field you can read here, so there is nothing to export`,
  import_too_large: msg`This file has more rows than this instance imports at once: split it first`,
  too_many_jobs: msg`Too many jobs running: wait for one to finish`,
  unknown_job: msg`Job not found`,
  invalid_job: msg`Invalid job`,
  job_not_retryable: msg`This job cannot be retried`,
  job_cancelled: msg`Job cancelled`,
  interrupted: msg`The job was interrupted by a restart. Start it again.`,
  invalid_file: msg`Invalid file`,
  invalid_logo: msg`A logo is a PNG, JPEG, or WebP image of 256 KiB at most`,
  file_too_large: msg`File too large`,
  smtp_not_configured: msg`Email is not set up on this instance`,
  backup_service_away: msg`The backup service does not answer: no backup was asked for`,
  invalid_smtp: msg`Invalid email settings: check the host, port, and password`,
  invalid_sender: msg`Mail leaves from one address: write it alone, or after a name as in "Orders <orders@example.org>"`,
  smtp_unreachable: msg`No mail relay answers at this host and port`,
  smtp_tls: msg`The connection to the mail relay cannot be encrypted and verified: 465 for TLS from the start, or 587 with STARTTLS, and a certificate this instance trusts (paste its authority under Connections if it is private)`,
  smtp_account: msg`The mail relay refused the username or the password`,
  no_recipients: msg`No accounts match this selection`,
  too_many_recipients: msg`Too many recipients (500 at most per send)`,
  too_many_notified: msg`The row names more people than one action notifies`,
  operator_mail_limited: msg`At most five notices an hour: try again later`,
  invalid_oidc: msg`Invalid OpenID Connect settings: the issuer must be an address in https://, and a provider saved for the first time needs its client secret`,
  oidc_unreachable: msg`No identity provider answers at this address. Check it, and that this instance may reach it.`,
  oidc_tls: msg`The identity provider answered, but its certificate could not be verified. If a private authority signed it, paste that authority under Certificate.`,
  oidc_no_discovery: msg`Something answers at this address, but not as an OpenID Connect issuer. Copy the issuer from the provider's own page, without /.well-known/openid-configuration at its end.`,
  oidc_other_issuer: msg`The identity provider calls itself by another address. Type the issuer exactly as it gives it`,
  invalid_saml: msg`The entry point must be an address in https://`,
  invalid_saml_certificate: msg`This certificate cannot be used: it is cut short, of another kind, or expired. Paste it whole, as a PEM file or as the provider's metadata writes it.`,
  github_unreachable: msg`GitHub did not answer as expected. Check that this instance may reach github.com and api.github.com, then try again.`,
  github_client_unknown: msg`GitHub does not know an application by this client ID and this secret. Copy both from the application's page at GitHub.`,
  github_no_organization: msg`GitHub knows no organization by this name. Type it as it is written in its address: github.com/name.`,
  password_sign_in_disabled: msg`Password sign-in is off: use single sign-on. An administrator signing in with a password should check it`,
  sso_required: msg`Turn on single sign-on (OIDC, SAML or GitHub) before requiring it for everyone`,
  sso_last_provider: msg`Single sign-on only is on: keep this identity provider, or turn that setting off first`,
  sso_last_password_admin: msg`Single sign-on only is on: this is the last administrator who can sign in with a password if the provider fails`,
  sso_password_admin_required: msg`Single sign-on only leaves administrators their password, the way in if the provider fails: first give an active administrator a password`,
  set_by_environment: msg`The instance's environment sets this: its operator changes it where the instance is installed`,
  sign_in_address_left_out: msg`This list leaves out the address you are saving it from, and would refuse your next sign-in. Add it, or check the trusted proxies if it is not yours`,
  sign_in_address_denied: msg`Sign-in is not allowed from this network address`,

  application_host_refused: msg`The applications of this host are not allowed here. An administrator allows them under Administration, Applications.`,
  application_unreachable: msg`This application's host did not say what it is. Try again in a moment.`,
  application_unreadable: msg`What this application says of itself is not enough to let it in. Tell whoever makes it.`,

  invalid_webhook: msg`Invalid webhook: a public HTTPS address or an email is required`,
  invalid_integration: msg`This integration is not valid. Check the address, the secret, and the events.`,
  unknown_integration: msg`This integration no longer exists`,
  integration_untestable: msg`This integration sends nothing as a test: what it receives shows that it works.`,
  integration_limit: msg`This instance already has as many integrations as it can`,
  invalid_notify_target: msg`This address is not allowed. Use HTTPS. A private network stays blocked unless you allow it on this page.`,
  notify_unknown_host: msg`No machine answers to this name. Check its spelling, and that the instance's DNS knows it.`,
  download_unreadable: msg`No file could be read at this address. Check that it opens the file without signing in.`,
  download_too_large: msg`The file at this address is too large to import (256 MB, 64 MB for Excel, 20 MB for JSON).`,
  download_is_a_page: msg`This address opens a web page, not a file. Use the link that downloads the file, shared with anyone who has it.`,
  download_address_refused: msg`Only a public HTTPS address can be read. Send a file from a private network instead.`,
  invalid_outbound_target: msg`This address is not allowed. Use HTTPS. A private network stays blocked unless an administrator allows it.`,
  webhook_headers_again: msg`This webhook now writes to another host: enter its HTTP header again, or take it off, so that it is not sent there unasked`,
  notify_secret_again: msg`This channel's address changed: enter its secret again, so that it is not sent to the new host unasked`,
  notify_needs_mail: msg`Configure the mail relay under Connections before this channel can send.`,
  invalid_delivery: msg`This delivery cannot be sent again`,
  webhook_switched_off: msg`This webhook is turned off: turn it on, then send again`,
  channel_switched_off: msg`This channel is turned off: turn it on, then send again`,
  syslog_unreachable: msg`The syslog collector did not take the event: check its address, its port, and the certificate it presents`,
  invalid_syslog_target: msg`This address is not allowed for a collector. One of a private network stays blocked unless private networks are allowed, under Notifications.`,
  invalid_automation: msg`Invalid automation`,
  field_never_told: msg`A change of this field starts nothing: watch the fields it is made from`,
  unknown_text_key: msg`A text puts in a name that nothing gives`,
  automation_not_callable: msg`The automation it calls was deleted, or is not one another starts on this table`,
  automation_switched_off: msg`The automation it calls is switched off`,
  too_many_waiting: msg`Too many runs of this automation are waiting already`,
  answer_too_long: msg`The answer to the call is longer than 256 kB, so none of its fields can be read. Ask the service for less, by the address`,
  every_row_failed: msg`Every row of the loop failed`,
  link_unknown: msg`No row of the linked table goes by this identifier or this title`,
  ambiguous_link: msg`Several rows of the linked table go by this title: name the one to link by its identifier`,
  failures_too_long: msg`What failed took more than a minute in all, so the run stopped`,
  answer_too_late: msg`The caller had stopped waiting for the answer`,
  call_address_refused: msg`An automation calls public HTTPS addresses only: this one is on a private network, or its name leads nowhere.`,
  mail_recipients: msg`The recipients must be 1 to 10 email addresses, separated by commas: they are empty, too many, or one is not an email address.`,
  mail_files: msg`The row holds more files than one mail carries: 20, of 10 MB in all.`,
  mail_file_gone: msg`A file this mail carries is no longer kept: take it out of its cell, or add it again.`,
  mail_reply_to: msg`Replies to a mail go to one email address: what is given is not one, or holds several.`,
  button_inactive: msg`This row does not meet the button’s condition.`,
  button_unread: msg`The button’s condition names a field that is gone or has changed: whoever manages the table can set it again.`,
  condition_untold: msg`This button acts under a condition on what is kept from you: someone it is not kept from changes it.`,
  button_unused: msg`No active automation answers this button. Add one to this table, with the button as its trigger, or turn it back on.`,
  scripts_disabled: msg`Scripts in automations are turned off on this instance`,
  unknown_secret: msg`This automation keeps no secret of that name`,
  secret_for_another_host: msg`A secret is sent only to the host it is kept for`,
  header_value: msg`A header of a call cannot carry this value: line breaks and some characters are not allowed there`,
  address_value: msg`A value cannot go in the address of a call: it is empty, or it would call another address`,
  secret_value_required: msg`Type the value of a new secret, and of one sent to another host`,
  invalid_script_request: msg`A script calls public https:// addresses only, with headers of its own`,
  trial_does_not_write: msg`A trial does not write`,
  trial_does_not_call: msg`A trial does not call an address`,
  script_requests_exhausted: msg`A script makes 10 calls at most`,
  script_request_failed: msg`The script's call got no answer`,
  invalid_lock_ttl: msg`Invalid lock duration`,

  unknown_source: msg`Source not found`,
  source_already_exists: msg`A source already has this name`,
  source_host_not_allowed: msg`This host is not allowed: the operator must allow it`,
  source_engine_unsupported: msg`This engine is not supported yet`,
  source_version_unsupported: msg`This server version is not supported: PostgreSQL 13, MySQL 8.0.16, MariaDB 10.6, SQL Server 2017, Oracle 19c, or later`,
  source_engine_mismatch: msg`The server is not of the chosen engine: MySQL and MariaDB differ`,
  function_unavailable: msg`This database engine cannot compute it`,
  source_time_zones_missing: msg`The server has no time zone tables: ask its administrator to load them (mysql_tzinfo_to_sql)`,
  source_unreachable: msg`Source unreachable: check the host, the port, and the firewall`,
  source_timeout: msg`The source did not answer in time`,
  source_tls_unavailable: msg`The source does not offer TLS: enable it on the server`,
  source_tls_too_old: msg`The server's TLS is too old: allow TLS 1.2 or later on it`,
  source_tls_required: msg`The server takes encrypted connections only: do not allow an unencrypted one for this source`,
  source_tls_failed: msg`The source's certificate is not trusted, or does not name this host: paste its certificate authority or its certificate, and use a host it names`,
  source_auth_failed: msg`Sign-in refused: check the account and the password`,
  source_auth_failed_in_clear: msg`Sign-in refused: check the account and the password. The server may also take this account over an encrypted connection only.`,
  source_address_refused: msg`The server does not let TableurDB in: allow this account there, on this database, from TableurDB's address`,
  source_unknown_database: msg`Database not found on the source`,
  source_admin_account: msg`This account is an administrator: create an account dedicated to TableurDB`,

  source_in_use: msg`Tables of this source are in a base, or in its trash: delete them first`,
  source_password_required: msg`Type the password again: a saved password goes only to the address, the engine and the encryption it was given for`,
  source_schema_changed: msg`The client's table changed: refresh its fields`,
  source_table_missing: msg`A table this page reads is no longer in the client's database, or the source's account may no longer read it`,
  source_query_failed: msg`The client's database refused the query`,
  source_query_too_complex: msg`SQL Server finds this read too complex: the table has too many computed fields for one query. This is a SQL Server limit.`,
  external_table_read_only: msg`Changes are not allowed on this table: an administrator can enable them in its source`,
  source_home_template: msg`A starting point is not applied when the tables live in a source. Create the base empty, then add its tables.`,
  source_home_not_duplicated: msg`A table that lives in an external source is not duplicated. Add another table there.`,
  source_home_field_type: msg`This kind of field is not a column of a table that lives in an external source. Multiple select, duration, collaborator, attachment, links, lookups, rollups, and the row's own times, authors, and number stay out.`,
  external_insert_off: msg`Adding rows is not allowed on this table: an administrator can enable it in its source`,
  external_delete_off: msg`Deleting rows is not allowed on this table: an administrator can enable it in its source`,
  external_table_no_key: msg`This table has no primary key: its rows cannot be changed`,
  external_table_too_wide: msg`This table has too many columns for a page to read in Oracle. Show a view of it in the database that holds fewer.`,
  external_action_unavailable: msg`This action is not available on a client's table yet`,
  external_table_synced: msg`This table is a copy refreshed on a schedule: change it in the client's database`,
  source_sync_too_large: msg`This table has over a million rows: read it live rather than from a copy`,
  source_conflict: msg`This value changed in the client's database since you read it: the current value now shows, make your change again if needed`,
  row_conflict: msg`Someone changed this value while you were changing it: the current value now shows, make your change again if needed`,
  saved_meanwhile: msg`Someone else saved this meanwhile: your change is not saved`,
  revert_stale: msg`This changed since you opened it. The history has been read again.`,
  matches_differ: msg`Another number of rows match now: count them again, nothing was written`,
  revert_unavailable: msg`This cannot be put back`,
  revert_file_gone: msg`A file from that version is no longer stored`,
  revert_not_exact: msg`This value holds more digits than a field can be given back: it was left as it is`,
  row_changed_elsewhere: msg`This row was changed outside TableurDB since it was sealed: take it back out of this state, check it, then seal it again`,
  source_row_missing: msg`This row no longer exists in the client's database`,
  source_row_busy: msg`Another application is changing this row: try again in a moment`,
  source_row_key_unknown: msg`The client's database does not give the new row's key: fill it in`,
  source_write_ignored: msg`The client's database kept this row as it was: a rule or a trigger there set the change aside, so nothing was changed`,
  source_key_changed: msg`The client's database gives this row another key as it is saved, and what TableurDB keeps for the row is kept under the one it has: nothing was changed`,
  source_rows_rekeyed: msg`This table was given another primary key in its database since you read this row, and nothing was changed: reload the page, then make your change again`,
  source_value_required: msg`The client's database requires a value`,
  source_value_duplicate: msg`This value already exists in the client's database`,
  source_value_reference: msg`The client's database cannot find the linked row`,
  source_value_check: msg`A rule of the client's database refuses this value`,
  source_value_too_long: msg`Text too long for the client's database column`,
  source_value_unrepresentable: msg`The client's database cannot keep these characters in this field, so nothing was changed`,
  number_too_long: msg`This number has more than 60 digits`,
  source_flag_holds_code: msg`This checkbox holds another value in the client's database, so it cannot be changed here`,
  source_value_invalid: msg`This value does not fit the client's database column`,
  source_write_denied: msg`The source's account may not make this change: its administrator can grant it`,
  source_write_refused: msg`The client's database refused the change`,
  external_table_schema: msg`TableurDB does not change a client's table: this field cannot be added or changed there`,
  external_option_kept: msg`The rows of a client's table keep the option they hold: add an option under the new name, change the rows, then remove the former one`,
  source_watch_column: msg`This column does not tell when a row changes: choose a date and time set on every change, or a rowversion`,
  source_watch_unavailable: msg`Change Tracking is off on this table, or the account lacks VIEW CHANGE TRACKING`,
  source_number_overflow: msg`This figure is too large for the client's database to compute`,
  source_text_too_long: msg`This text is too long for the client's database to compute`,
  not_comparable: msg`This field holds long text its database cannot sort, group, or compare`,
  no_funnel_steps: msg`This field has no steps a funnel can draw: choose a single select, or the row state`,
  control_plane_sort: msg`This field is kept in TableurDB: it cannot sort or group a live client table`,
  control_plane_filter: msg`This field is kept in TableurDB: on a live client table it filters only a view, with conditions joined by AND`,
  control_plane_formula: msg`This field is kept in TableurDB: formulas, lookups, and rollups cannot read it`,
  control_plane_filter_broad: msg`This filter on a field kept in TableurDB matches more than 1,000 rows: narrow it`,
  source_side_in_use: msg`Fields are kept in this side schema: it cannot change while they exist`,
  source_side_missing: msg`The schema kept for TableurDB does not exist in the client's database: its administrator must create it`,
  source_side_denied: msg`The source's account may not create tables in the schema kept for TableurDB: its administrator must allow it`,
  source_changes_expired: msg`SQL Server no longer kept the changes: the table was read again in full`,
  source_watch_future: msg`Rows are dated ahead of the source's clock: each is told once, and later changes still show`,

  release_check_disabled: msg`Turn on the release check in Health first`,
  release_check_failed: msg`Could not reach the release feed`,

  invalid_input: msg`Invalid input`,
  unauthenticated: msg`Sign in to continue`,
  request_rejected: msg`Request refused`,
  not_found: msg`Not found`,
  internal_error: msg`Internal error`,
};

/**
 * A call that got no answer of the server's own: the network gone, the
 * API restarting, a proxy in front of it failing. Nothing refused it.
 */
const UNREACHED = msg`The server could not be reached. Check your connection, then try again.`;

/** A message and what it is about, such as a field: `Champ inconnu : prix`. */
const WITH_DETAIL = msg`${{ message: "" }}: ${{ detail: "" }}`;

/**
 * The failures whose detail says more than what they are about, each a
 * sentence of its own around it. A formula past its length names the
 * field that weighs most in it, the one to shorten or read another way.
 */
const SAID_WITH: Partial<Record<ErrorCode, MessageDescriptor>> = {
  form_field_hidden: msg`This form no longer asks for “${{ detail: "" }}”: your answer there would be lost. Look at the form again, then send it.`,
  application_host_refused: msg`This application introduces itself from ${{ detail: "" }}, whose applications are not allowed here. An administrator allows them under Administration, Applications.`,
  application_unreachable: msg`${{ detail: "" }} did not say what this application is. Try again in a moment. If it lasts, the instance may not reach that host.`,
  application_unreadable: msg`What this application says of itself at ${{ detail: "" }} is not enough to let it in. Tell whoever makes it.`,
  state_gone: msg`Rows of “${{ detail: "" }}” are in a state its status circuit no longer has: they cannot be copied. Open the circuit, say where they go, and save it. Then start again.`,
  invalid_formula: msg`Not expected here: ${{ detail: "" }}`,
  formula_too_large: msg`Formula too long once the fields it reads are written out in it, most of all ${{ detail: "" }}`,
  field_never_told: msg`A change of “${{ detail: "" }}” starts nothing: watch the fields it is made from.`,
  unknown_text_key: msg`A text puts in ${{ detail: "" }}, which nothing gives. Use the names listed under the actions.`,
  address_value: msg`The value of ${{ detail: "" }} cannot go in the address of a call: it is empty, or it would call another address.`,
  import_column_gone: msg`The file no longer has a column named “${{ detail: "" }}”. Name it as the file does now, in the automation.`,
  import_lines_unsure: msg`This import stopped as the database wrote lines ${{ detail: "" }} of the file: they may be in the table or not. Look for them there, then import the lines that are missing.`,
  import_quote_open: msg`Line ${{ detail: "" }}: a quotation mark is opened and never closed`,
  import_too_many_columns: msg`This file has too many columns: ${{ detail: "" }} at most`,
  import_line_too_long: msg`Line ${{ detail: "" }} has more cells than there are columns. Put a text that holds the separator between quotation marks`,
  import_too_many_sheets: msg`This workbook has too many sheets: ${{ detail: "" }} at most`,
};

/**
 * What an input takes, by the name it has in the call: a refusal of its
 * shape only names it, and "port" says neither which field nor its bounds.
 * A test holds the bounds to the schemas'.
 */
const SAID_OF_INPUT: Readonly<Record<string, MessageDescriptor>> = {
  port: msg`Port: a whole number from 1 to 65535`,
  replicaPort: msg`Replica port: a whole number from 1 to 65535`,
  connectionLimit: msg`Connections at most: a whole number from 1 to 50`,
  queryTimeoutMs: msg`Time limit per query: from 1 to 300 seconds`,
  timeZone: msg`Unknown time zone: choose one of the list, such as Europe/Paris`,
  sideSchema: msg`The name of the schema takes letters without accents, digits and underscores, and does not start with a digit`,
  issuer: msg`Issuer URL: a whole address, such as https://id.example.org`,
  entryPoint: msg`Entry point: a whole address, such as https://idp.example.org/sso`,
  email: msg`Email: a whole address, such as ada@example.org`,
  target: msg`Target: a whole address, of 500 characters at most`,
  displayName: msg`A display name takes at most 80 characters, with a letter or a digit among them.`,
};

type Reason = {
  code: ErrorCode;
  detail?: string;
  /** The item of a batch it is about, by its place from 0. */
  record?: number;
  /** The field whose value is refused, by its name. */
  field?: string;
};

function asReason(value: unknown): Reason | undefined {
  if (!value || typeof value !== "object" || !("code" in value)) return;
  if (!isErrorCode(value.code)) return;
  const detail =
    "detail" in value && typeof value.detail === "string"
      ? value.detail
      : undefined;
  const record =
    "record" in value && typeof value.record === "number"
      ? value.record
      : undefined;
  const field =
    "field" in value && typeof value.field === "string"
      ? value.field
      : undefined;
  return { code: value.code, detail, record, field };
}

/**
 * The code of a failure, wherever it comes from: a tRPC call
 * (`data.reason`), one refused before its procedure ran (the `cause`, an
 * HTTP route's refusal: `hearRefusals`), an HTTP route's body (`code`),
 * or a job (`reason`).
 */
export function reasonOf(cause: unknown): Reason {
  return givenReason(cause) ?? { code: "request_rejected" };
}

/**
 * Whether the server said why: false for a call that never reached it
 * (the network gone, the API restarting), which has no code to translate.
 */
export function hasReason(cause: unknown): boolean {
  return givenReason(cause) !== undefined;
}

/**
 * Whether a call to the server got no answer of the server's own, rather
 * than a refusal: said "Request refused", it sent people looking for a
 * right they lacked while their connection was gone.
 */
export function unreached(cause: unknown): boolean {
  return (
    cause instanceof Unreached ||
    (cause instanceof TRPCClientError && !hasReason(cause))
  );
}

/** Refusals of the moment: they say nothing of what the reader may see. */
const OF_THE_MOMENT: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  "database_busy",
  "instance_maintenance",
  "read_timeout",
  "reads_busy",
  "source_timeout",
  "source_unreachable",
]);

/**
 * Whether a read failed for a reason that passes: no answer, or a server
 * or a client's database that is busy, slow or away. What the page shows
 * is then what was last read, and may stay.
 */
export function passes(cause: unknown): boolean {
  return unreached(cause) || OF_THE_MOMENT.has(reasonOf(cause).code);
}

/**
 * Whether a read that failed is worth asking again by itself: not what the
 * server refused, which it refuses again a second later, while the page
 * still says it waits.
 */
export function worthAsking(cause: unknown): boolean {
  const reason = givenReason(cause);
  return reason === undefined || passes(cause) || ERRORS[reason.code][0] >= 500;
}

/**
 * Whether the server answered with one of these codes. A read that failed
 * another way (the server down, the network gone, too many requests) did
 * not say so: a page must not tell a person that what they asked for does
 * not exist when it only could not be read.
 */
export function refusedAs(
  cause: unknown,
  ...codes: readonly ErrorCode[]
): boolean {
  const reason = givenReason(cause);
  return reason !== undefined && codes.includes(reason.code);
}

/**
 * Whether a code is refused because one was sent: it may be in hand still,
 * and a page loaded again since (a phone, back from the mail) takes it.
 */
export function codeSentBefore(cause: unknown): boolean {
  return refusedAs(cause, "email_otp_rate_limited", "email_otp_hour_limit");
}

function givenReason(cause: unknown): Reason | undefined {
  if (!cause || typeof cause !== "object") return;
  if ("data" in cause && cause.data && typeof cause.data === "object") {
    const fromTrpc = asReason(
      "reason" in cause.data ? cause.data.reason : undefined,
    );
    if (fromTrpc) return fromTrpc;
  }
  if (cause instanceof TRPCClientError) {
    const beforeCall = asReason(cause.cause);
    if (beforeCall) return beforeCall;
  }
  if ("reason" in cause) {
    const fromJob = asReason(cause.reason);
    if (fromJob) return fromJob;
  }
  return asReason(cause);
}

const BY_MESSAGE = new Map<string, ErrorCode>(
  (Object.keys(ERRORS) as ErrorCode[]).map((code) => [ERRORS[code][1], code]),
);

/**
 * The code of a failure stored as text by a record made without codes:
 * an automation step or a webhook delivery (`Unknown column: prix`).
 */
function storedReason(text: string): Reason | undefined {
  const exact = BY_MESSAGE.get(text);
  if (exact) return { code: exact };
  const colon = text.indexOf(": ");
  const code = colon > 0 ? BY_MESSAGE.get(text.slice(0, colon)) : undefined;
  return code ? { code, detail: text.slice(colon + 2) } : undefined;
}

/** The fields of the page a failure is said on, by their own names. */
type Named = ReadonlyArray<{ name: string; label: string }>;
const NO_FIELDS: Named = [];

/** What a refusal is about; a field among `fields`, by its label. */
function aboutWhat({ detail, field }: Reason, fields: Named) {
  if (detail === undefined || detail !== field) return detail;
  return fields.find(({ name }) => name === field)?.label ?? detail;
}

/**
 * What a failure says, before it is put in the person's language: the
 * catalogs' message, with what it is about when it says (a field, a
 * value), or the text an older record stored, when no message knows it.
 */
export function errorSaid(
  cause: unknown,
  fields: Named = NO_FIELDS,
): string | { message: MessageDescriptor; detail?: string } {
  if (typeof cause === "string") {
    const value = knownText(cause);
    if (value) return { message: value };
    const stored = storedReason(cause);
    if (!stored) return cause;
    cause = stored;
  }
  if (cause instanceof SaidNoFault) return { message: cause.said };
  if (unreached(cause)) return { message: UNREACHED };
  const reason = reasonOf(cause);
  if (reason.code === "invalid_input" && reason.detail !== undefined) {
    // The last step of its path: `trigger.timeZone`.
    const field = reason.detail.slice(reason.detail.lastIndexOf(".") + 1);
    const takes = Object.hasOwn(SAID_OF_INPUT, field)
      ? SAID_OF_INPUT[field]
      : undefined;
    if (takes) return { message: takes };
  }
  if (reason.code === "unknown_column" && reason.detail === REMOVED_FIELD) {
    return { message: msg`Deleted field` };
  }
  const sentence = SAID_WITH[reason.code];
  const detail = aboutWhat(reason, fields);
  if (sentence && detail !== undefined) {
    return { message: { ...sentence, values: { detail } } };
  }
  return { message: ERROR_MESSAGES[reason.code], detail };
}

/**
 * Turns a failure into a sentence in the person's language: a thrown
 * error, a response body, a job, or the text an older record stored. One
 * about a field of `fields` names it as they know it.
 */
export function useErrorText(
  fields: Named = NO_FIELDS,
): (cause: unknown) => string {
  const { i18n } = useLingui();
  return useCallback(
    (cause: unknown) => {
      const said = errorSaid(cause, fields);
      if (typeof said === "string") return said;
      const message = i18n._(said.message);
      return said.detail === undefined
        ? message
        : i18n._({
            ...WITH_DETAIL,
            values: { message, detail: said.detail },
          });
    },
    [i18n, fields],
  );
}
