-- A comment may name the field of its row it is about: said on the cell, read
-- by whoever is shown that field, and gone with the field when it is deleted
-- for good, as what the field held is (ADR 0248). A reply carries the field
-- of what it answers. The comments that are there stay on their row.
ALTER TABLE comments
  ADD COLUMN column_id uuid,
  ADD CONSTRAINT comments_column_id_fkey
    FOREIGN KEY (column_id) REFERENCES data_columns(id) ON DELETE CASCADE;

CREATE INDEX comments_column ON comments USING btree (column_id)
  WHERE column_id IS NOT NULL;
