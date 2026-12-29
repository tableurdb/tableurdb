-- A webhook whose address is out of order (ADR 0283): since when nothing has
-- gone through, when its maker was told, and until when it is left alone. How
-- many deliveries were given up in a row said how busy its table was, not how
-- long the address had been failing.
SELECT set_config('tableurdb.migrate', 'on', true);

UPDATE webhooks SET disabled_reason = 'failing' WHERE disabled_reason IS NOT NULL;

ALTER TABLE webhooks
    DROP COLUMN failure_count,
    ADD COLUMN failing_since timestamp with time zone,
    ADD COLUMN failing_told_at timestamp with time zone,
    ADD COLUMN quiet_until timestamp with time zone,
    ADD CONSTRAINT webhooks_disabled_reason CHECK (disabled_reason IN ('failing', 'gone'));

-- It is told: one more kind in the bell, one more event to choose.
ALTER TYPE notification_kind ADD VALUE 'webhook_failing';

ALTER TABLE notification_defaults
    DROP CONSTRAINT notification_defaults_event,
    ADD CONSTRAINT notification_defaults_event CHECK (event = ANY (ARRAY[
        'mention', 'reply', 'assigned', 'automation', 'automation_failed',
        'webhook_disabled', 'webhook_failing', 'restore_point_failed', 'row_changed',
        'proposal', 'role_given', 'owner_named', 'role_ending', 'access_review',
        'account_locked', 'admin_access', 'acting_as', 'acting_as_bases',
        'password_changed', 'factors_removed', 'factor_added', 'sso_linked',
        'locked', 'inactive_soon', 'inactive_disabled'
    ]));

ALTER TABLE notification_digest_items
    DROP CONSTRAINT notification_digest_event,
    ADD CONSTRAINT notification_digest_event CHECK (event = ANY (ARRAY[
        'mention', 'reply', 'assigned', 'automation', 'automation_failed',
        'webhook_disabled', 'webhook_failing', 'restore_point_failed', 'row_changed',
        'proposal', 'role_given', 'owner_named', 'role_ending', 'access_review',
        'account_locked', 'admin_access', 'acting_as', 'acting_as_bases',
        'password_changed', 'factors_removed', 'factor_added', 'sso_linked',
        'locked', 'inactive_soon', 'inactive_disabled'
    ]));

ALTER TABLE notification_preferences
    DROP CONSTRAINT notification_preferences_event,
    ADD CONSTRAINT notification_preferences_event CHECK (event = ANY (ARRAY[
        'mention', 'reply', 'assigned', 'automation', 'automation_failed',
        'webhook_disabled', 'webhook_failing', 'restore_point_failed', 'row_changed',
        'proposal', 'role_given', 'owner_named', 'role_ending', 'access_review',
        'account_locked', 'admin_access', 'acting_as', 'acting_as_bases',
        'password_changed', 'factors_removed', 'factor_added', 'sso_linked',
        'locked', 'inactive_soon', 'inactive_disabled'
    ]));
