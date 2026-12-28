-- A public link may be kept to the people signed in to the instance (ADR
-- 0261): its address alone then opens nothing. The links that are there go on
-- opening for whoever holds them.
ALTER TABLE delegated_accesses
  ADD COLUMN signed_in_only boolean DEFAULT false NOT NULL;

ALTER TABLE delegated_accesses
  ADD CONSTRAINT delegated_accesses_signed_in_only
  CHECK (kind = 'link' OR NOT signed_in_only);

DROP TRIGGER audit_catalog_link ON delegated_accesses;

CREATE TRIGGER audit_catalog_link
  AFTER UPDATE OF revoked_at, ends_at, allow_copy, embed_origins,
    password_changed_at, known_fields, signed_in_only
  ON delegated_accesses
  FOR EACH ROW WHEN (new.kind = 'link')
  EXECUTE FUNCTION audit_catalog();
