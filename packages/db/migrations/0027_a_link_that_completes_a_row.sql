-- A form's public link may complete one row that is there, rather than add
-- one (ADR 0266): the link names the row. The links that are there go on
-- adding rows.
ALTER TABLE delegated_accesses
  ADD COLUMN record_id text;

ALTER TABLE delegated_accesses
  ADD CONSTRAINT delegated_accesses_record
  CHECK (record_id IS NULL OR (kind = 'link' AND view_id IS NOT NULL));

-- The links that complete a row are looked for from that row.
CREATE INDEX delegated_accesses_record
  ON delegated_accesses (record_id) WHERE record_id IS NOT NULL;
