-- A base may keep itself (ADR 0263): a restore point each day or each week,
-- the last few of them. One line a base, gone with it.
CREATE TABLE restore_schedules (
    base_id uuid NOT NULL,
    every text NOT NULL,
    at text NOT NULL,
    weekday smallint DEFAULT 0 NOT NULL,
    time_zone text NOT NULL,
    keep smallint NOT NULL,
    set_by uuid,
    next_run_at timestamp with time zone NOT NULL,
    -- The job of the point being made, until how it ended is written here.
    job_id uuid,
    ended_at timestamp with time zone,
    outcome text,
    error_code text,
    CONSTRAINT restore_schedules_pkey PRIMARY KEY (base_id),
    CONSTRAINT restore_schedules_base_id_fkey FOREIGN KEY (base_id) REFERENCES bases(id) ON DELETE CASCADE,
    CONSTRAINT restore_schedules_set_by_fkey FOREIGN KEY (set_by) REFERENCES users(id) ON DELETE SET NULL,
    CONSTRAINT restore_schedules_job_id_fkey FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE SET NULL,
    CONSTRAINT restore_schedules_every CHECK (every IN ('day', 'week')),
    CONSTRAINT restore_schedules_weekday CHECK (weekday BETWEEN 0 AND 6),
    CONSTRAINT restore_schedules_keep CHECK (keep >= 1),
    CONSTRAINT restore_schedules_outcome CHECK (outcome IN ('made', 'unchanged', 'failed')),
    CONSTRAINT restore_schedules_ended CHECK ((outcome IS NULL) = (ended_at IS NULL))
);
CREATE INDEX restore_schedules_next_run ON restore_schedules USING btree (next_run_at);
CREATE INDEX restore_schedules_set_by ON restore_schedules USING btree (set_by) WHERE set_by IS NOT NULL;
CREATE INDEX restore_schedules_job_id ON restore_schedules USING btree (job_id) WHERE job_id IS NOT NULL;

-- What a person chose is on the change trail; its runs are not.
CREATE TRIGGER audit_catalog
  AFTER INSERT OR DELETE ON restore_schedules
  FOR EACH ROW EXECUTE FUNCTION audit_catalog();
CREATE TRIGGER audit_catalog_settings
  AFTER UPDATE OF every, at, weekday, time_zone, keep ON restore_schedules
  FOR EACH ROW EXECUTE FUNCTION audit_catalog();

-- Which points the base made by itself, and a digest of what each holds, by
-- which the next one knows that nothing has changed.
ALTER TABLE restore_points
  ADD COLUMN automatic boolean DEFAULT false NOT NULL,
  ADD COLUMN digest text;

-- A point a base could not make is told: one more kind in the bell, one more
-- event to choose.
ALTER TYPE notification_kind ADD VALUE 'restore_point_failed';

ALTER TABLE notification_defaults
    DROP CONSTRAINT notification_defaults_event,
    ADD CONSTRAINT notification_defaults_event CHECK (event = ANY (ARRAY[
        'mention', 'reply', 'assigned', 'automation', 'automation_failed',
        'webhook_disabled', 'restore_point_failed', 'row_changed', 'proposal',
        'role_given', 'owner_named', 'role_ending', 'access_review', 'account_locked',
        'admin_access', 'acting_as', 'acting_as_bases', 'password_changed',
        'factors_removed', 'factor_added', 'sso_linked', 'locked',
        'inactive_soon', 'inactive_disabled'
    ]));

ALTER TABLE notification_digest_items
    DROP CONSTRAINT notification_digest_event,
    ADD CONSTRAINT notification_digest_event CHECK (event = ANY (ARRAY[
        'mention', 'reply', 'assigned', 'automation', 'automation_failed',
        'webhook_disabled', 'restore_point_failed', 'row_changed', 'proposal',
        'role_given', 'owner_named', 'role_ending', 'access_review', 'account_locked',
        'admin_access', 'acting_as', 'acting_as_bases', 'password_changed',
        'factors_removed', 'factor_added', 'sso_linked', 'locked',
        'inactive_soon', 'inactive_disabled'
    ]));

ALTER TABLE notification_preferences
    DROP CONSTRAINT notification_preferences_event,
    ADD CONSTRAINT notification_preferences_event CHECK (event = ANY (ARRAY[
        'mention', 'reply', 'assigned', 'automation', 'automation_failed',
        'webhook_disabled', 'restore_point_failed', 'row_changed', 'proposal',
        'role_given', 'owner_named', 'role_ending', 'access_review', 'account_locked',
        'admin_access', 'acting_as', 'acting_as_bases', 'password_changed',
        'factors_removed', 'factor_added', 'sso_linked', 'locked',
        'inactive_soon', 'inactive_disabled'
    ]));
