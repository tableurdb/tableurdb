-- Whether a client's column holds a value on every row, as its database
-- declared it the last time the table's fields were read: a sort by it then
-- asks nothing of empty cells, and the client's index serves it both ways
-- (ADR 0258). False until the fields are read again.
ALTER TABLE data_columns
  ADD COLUMN external_never_empty boolean DEFAULT false NOT NULL;
