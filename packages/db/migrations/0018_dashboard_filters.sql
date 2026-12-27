-- A dashboard may share filters between its widgets (ADR 0253): each names a
-- field of several tables. What a reader chooses in them is not kept here.
ALTER TABLE dashboards
  ADD COLUMN filters jsonb DEFAULT '[]'::jsonb NOT NULL,
  ADD CONSTRAINT dashboards_filters_list CHECK (jsonb_typeof(filters) = 'array');

DROP TRIGGER audit_catalog_settings ON dashboards;

CREATE TRIGGER audit_catalog_settings
  AFTER UPDATE OF name, description, filters ON dashboards
  FOR EACH ROW EXECUTE FUNCTION audit_catalog();
