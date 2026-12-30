-- A calendar feed whose view names no day told the first day its table had,
-- whichever that became. It keeps the one it began with (ADR 0310); a feed
-- that is there takes it when it is next read. No reference: a field deleted
-- for good leaves the feed without a day, and not with another.
ALTER TABLE delegated_accesses
  ADD COLUMN day_field uuid,
  ADD CONSTRAINT delegated_accesses_day_field
  CHECK (day_field IS NULL OR kind = 'feed');
