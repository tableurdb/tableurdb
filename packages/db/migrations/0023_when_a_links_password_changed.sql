-- A public link is changed without another address (ADR 0259). The trail never
-- holds a link's password, even hashed: it now holds the day the password was
-- given, and nothing once it is taken off, which is what an auditor asks.
ALTER TABLE delegated_accesses ADD COLUMN password_changed_at timestamptz;

UPDATE delegated_accesses
   SET password_changed_at = created_at
 WHERE password_hash IS NOT NULL;

ALTER TABLE delegated_accesses
  ADD CONSTRAINT delegated_accesses_password_changed
  CHECK ((password_changed_at IS NULL) = (password_hash IS NULL));

-- A link's end, its password and its sites change in one statement: they are
-- one line of the trail, not one for each trigger that names a column.
DROP TRIGGER audit_catalog_settings ON delegated_accesses;
DROP TRIGGER audit_catalog_end ON delegated_accesses;

CREATE TRIGGER audit_catalog_settings
  AFTER UPDATE OF name, permissions, base_ids, revoked_at
  ON delegated_accesses
  FOR EACH ROW WHEN (new.kind <> 'link')
  EXECUTE FUNCTION audit_catalog();

CREATE TRIGGER audit_catalog_end
  AFTER UPDATE OF ends_at
  ON delegated_accesses
  FOR EACH ROW WHEN (new.kind NOT IN ('application', 'link'))
  EXECUTE FUNCTION audit_catalog();

CREATE TRIGGER audit_catalog_link
  AFTER UPDATE OF revoked_at, ends_at, allow_copy, embed_origins,
    password_changed_at, known_fields
  ON delegated_accesses
  FOR EACH ROW WHEN (new.kind = 'link')
  EXECUTE FUNCTION audit_catalog();
