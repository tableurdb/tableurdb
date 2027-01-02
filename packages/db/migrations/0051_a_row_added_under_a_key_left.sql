-- A row added to a client's table under the key of one that is gone starts
-- with nothing of it: what was kept for that one ends, a seal included, and
-- the trail says so in the same transaction.
CREATE OR REPLACE FUNCTION tableurdb_hold_seals() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND NOT EXISTS (SELECT 1 FROM data_tables t WHERE t.id = OLD.table_id) THEN
    RETURN NULL;
  END IF;
  IF EXISTS (
    SELECT 1
      FROM external_status_events e
     WHERE e.table_id = OLD.table_id AND e.row_id = OLD.row_id
       AND (e.action IN ('submit', 'lock', 'unlock', 'sign', 'transition', 'resealed')
            OR (e.action = 'replaced' AND TG_OP = 'DELETE'))
       AND e.xmin = pg_current_xact_id()::xid
  ) THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'Row locked';
END;
$$;
