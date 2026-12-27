-- A view's public link showed a field from the moment it was added to the
-- table, to whoever held its address. A link now keeps the fields its table
-- had when it was made, and shows no other until someone says so (ADR 0245).
-- The links that are there go on showing what they show.
SELECT set_config('tableurdb.migrate', 'on', true);

ALTER TABLE delegated_accesses ADD COLUMN known_fields uuid[];

UPDATE delegated_accesses a
   SET known_fields = ARRAY(
         SELECT c.id
           FROM data_columns c
           JOIN views v ON v.table_id = c.table_id
          WHERE v.id = a.view_id
            AND c.deleted_at IS NULL
       )
 WHERE a.kind = 'link'
   AND a.view_id IS NOT NULL;

ALTER TABLE delegated_accesses
  ADD CONSTRAINT delegated_accesses_known_fields
  CHECK ((known_fields IS NOT NULL) = (kind = 'link' AND view_id IS NOT NULL));

DROP TRIGGER audit_catalog_settings ON delegated_accesses;

CREATE TRIGGER audit_catalog_settings
  AFTER UPDATE OF name, permissions, base_ids, revoked_at, allow_copy,
    embed_origins, password_hash, known_fields
  ON delegated_accesses
  FOR EACH ROW EXECUTE FUNCTION audit_catalog();
