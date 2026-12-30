-- Automations and webhooks act with the rights of whoever made them, and stop
-- without a word once that person may not (ADR 0290): when whoever may take
-- them over was told, until somebody has, or their author is back.
ALTER TABLE automations ADD COLUMN author_gone_told_at timestamp with time zone;
ALTER TABLE webhooks ADD COLUMN author_gone_told_at timestamp with time zone;

ALTER TYPE notification_kind ADD VALUE 'author_gone';

ALTER TABLE notification_defaults
    DROP CONSTRAINT notification_defaults_event,
    ADD CONSTRAINT notification_defaults_event CHECK (event = ANY (ARRAY[
        'mention', 'reply', 'assigned', 'automation', 'automation_failed',
        'webhook_disabled', 'webhook_failing', 'author_gone', 'restore_point_failed', 'row_changed',
        'proposal', 'role_given', 'owner_named', 'role_ending', 'access_review',
        'account_locked', 'admin_access', 'acting_as', 'acting_as_bases',
        'password_changed', 'factors_removed', 'factor_added', 'sso_linked',
        'locked', 'inactive_soon', 'inactive_disabled'
    ]));

ALTER TABLE notification_digest_items
    DROP CONSTRAINT notification_digest_event,
    ADD CONSTRAINT notification_digest_event CHECK (event = ANY (ARRAY[
        'mention', 'reply', 'assigned', 'automation', 'automation_failed',
        'webhook_disabled', 'webhook_failing', 'author_gone', 'restore_point_failed', 'row_changed',
        'proposal', 'role_given', 'owner_named', 'role_ending', 'access_review',
        'account_locked', 'admin_access', 'acting_as', 'acting_as_bases',
        'password_changed', 'factors_removed', 'factor_added', 'sso_linked',
        'locked', 'inactive_soon', 'inactive_disabled'
    ]));

ALTER TABLE notification_preferences
    DROP CONSTRAINT notification_preferences_event,
    ADD CONSTRAINT notification_preferences_event CHECK (event = ANY (ARRAY[
        'mention', 'reply', 'assigned', 'automation', 'automation_failed',
        'webhook_disabled', 'webhook_failing', 'author_gone', 'restore_point_failed', 'row_changed',
        'proposal', 'role_given', 'owner_named', 'role_ending', 'access_review',
        'account_locked', 'admin_access', 'acting_as', 'acting_as_bases',
        'password_changed', 'factors_removed', 'factor_added', 'sso_linked',
        'locked', 'inactive_soon', 'inactive_disabled'
    ]));
