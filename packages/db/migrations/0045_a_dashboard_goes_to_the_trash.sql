-- A dashboard deleted waits in its base's trash, and comes back from it as a
-- table or a view does (ADR 0298). Its name is free meanwhile.
ALTER TABLE dashboards
  ADD COLUMN deleted_at timestamp with time zone,
  ADD COLUMN deleted_by uuid REFERENCES users(id) ON DELETE SET NULL;

DROP INDEX dashboards_base_name;
CREATE UNIQUE INDEX dashboards_base_name_live ON dashboards (base_id, name)
  WHERE deleted_at IS NULL;

DROP TRIGGER audit_catalog_settings ON dashboards;
CREATE TRIGGER audit_catalog_settings
  AFTER UPDATE OF name, description, filters, deleted_at ON dashboards
  FOR EACH ROW EXECUTE FUNCTION audit_catalog();
