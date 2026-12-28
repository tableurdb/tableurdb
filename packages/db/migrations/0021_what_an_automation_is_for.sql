-- What an automation is there for, in words. Those of its steps are kept
-- with them, in `actions`.
ALTER TABLE automations
  ADD COLUMN description text,
  ADD CONSTRAINT automations_description CHECK (((description IS NULL) OR (char_length(description) <= 2000)));

DROP TRIGGER audit_catalog_settings ON automations;

CREATE TRIGGER audit_catalog_settings
  AFTER UPDATE OF name, description, enabled, trigger, actions, created_by, secrets ON automations
  FOR EACH ROW EXECUTE FUNCTION audit_catalog();
