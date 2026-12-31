-- What a calendar feed says of each row besides its days and its name: the
-- field its place is read in, and those its description tells, as whoever has
-- the address chose. By identifier, as a link keeps the fields it knows: a
-- field renamed is still said, and one made later under a former name is not.
-- A feed that is there says no more than it did.
ALTER TABLE delegated_accesses
  ADD COLUMN place_field uuid,
  ADD COLUMN said_fields uuid[],
  ADD CONSTRAINT delegated_accesses_said_fields
  CHECK (kind = 'feed' OR (place_field IS NULL AND said_fields IS NULL));

-- An address that says more is a change to who reads what: on the trail.
CREATE TRIGGER audit_catalog_said
  AFTER UPDATE OF place_field, said_fields
  ON delegated_accesses
  FOR EACH ROW WHEN (
    (old.place_field, old.said_fields)
      IS DISTINCT FROM (new.place_field, new.said_fields)
  )
  EXECUTE FUNCTION audit_catalog();
