-- The DBA of a client's table gave it another primary key, or took the one
-- it had away. What TableurDB keeps for its rows is kept under the key they
-- had then (ADR 0312): the table keeps that key in mind, and no other, until
-- each of those rows is found under its new one.
ALTER TABLE data_tables
  ADD COLUMN external_former_key jsonb,
  ADD COLUMN external_key_held text,
  ADD CONSTRAINT data_tables_external_former_key CHECK (
    (external_former_key IS NULL) = (external_key_held IS NULL)
    AND (external_former_key IS NULL
         OR (jsonb_typeof(external_former_key) = 'array'
             AND external_key = '[]'::jsonb))
  );

-- The trail of a client's row names it by its key. Where the rows take
-- another, its entries follow them, and only them: each renaming is told by
-- an entry of the same transaction, `rekeyed`, which says the key before.
CREATE FUNCTION tableurdb_rename_client_rows(target_table uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  former text[];
  later text[];
  told uuid[];
BEGIN
  SELECT array_agg(e.detail ->> 'from'), array_agg(e.row_id), array_agg(e.id)
    INTO former, later, told
    FROM external_status_events e
   WHERE e.table_id = target_table AND e.action = 'rekeyed'
     AND e.xmin = pg_current_xact_id()::xid;
  IF told IS NULL THEN
    RETURN;
  END IF;
  IF (SELECT count(DISTINCT k) FROM unnest(former) k) <> cardinality(told)
     OR (SELECT count(DISTINCT k) FROM unnest(later) k) <> cardinality(told) THEN
    RAISE EXCEPTION 'Audit immutable';
  END IF;
  -- No row takes a name whose own trail stays there: two would be one.
  IF EXISTS (SELECT FROM external_status_events e
              WHERE e.table_id = target_table AND e.row_id = ANY (later)
                AND NOT (e.row_id = ANY (former)) AND NOT (e.id = ANY (told)))
     OR EXISTS (SELECT FROM external_writes w
                 WHERE w.table_id = target_table AND w.row_id = ANY (later)
                   AND NOT (w.row_id = ANY (former)))
     OR EXISTS (SELECT FROM row_signatures s
                 WHERE s.table_id = target_table AND s.record_id = ANY (later)
                   AND NOT (s.record_id = ANY (former))) THEN
    RAISE EXCEPTION 'Audit immutable';
  END IF;
  PERFORM set_config('tableurdb.rename_rows', 'on', true);
  UPDATE external_writes w SET row_id = k.later
    FROM unnest(former, later) k(former, later)
   WHERE w.table_id = target_table AND w.row_id = k.former;
  UPDATE external_write_steps s
     SET detail = jsonb_set(s.detail, '{rowId}', to_jsonb(k.later))
    FROM external_writes w, unnest(former, later) k(former, later)
   WHERE w.table_id = target_table AND s.write_id = w.id
     AND s.detail ->> 'rowId' = k.former;
  UPDATE row_signatures s SET record_id = k.later
    FROM unnest(former, later) k(former, later)
   WHERE s.table_id = target_table AND s.record_id = k.former;
  UPDATE external_status_events e SET row_id = k.later
    FROM unnest(former, later) k(former, later)
   WHERE e.table_id = target_table AND e.row_id = k.former
     AND NOT (e.id = ANY (told));
  PERFORM set_config('tableurdb.rename_rows', '', true);
END;
$$;
REVOKE ALL ON FUNCTION tableurdb_rename_client_rows(target_table uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION prevent_audit_tampering() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'DELETE'
    AND TG_TABLE_NAME = 'audit_events'
    AND current_setting('tableurdb.purge_audit', true) = 'on'
    AND tableurdb_role_owns_store(current_user) THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE'
    AND current_setting('tableurdb.anonymize', true) = 'on'
    AND tableurdb_role_owns_store(current_user) THEN
    IF TG_TABLE_NAME = 'row_signatures'
      AND to_jsonb(NEW) - 'user_id' - 'display_name'
        = to_jsonb(OLD) - 'user_id' - 'display_name' THEN
      RETURN NEW;
    END IF;
    IF TG_TABLE_NAME <> 'row_signatures'
      AND to_jsonb(NEW) - 'user_id' - 'impersonated_user_id'
        = to_jsonb(OLD) - 'user_id' - 'impersonated_user_id' THEN
      RETURN NEW;
    END IF;
  END IF;
  -- A client's row under another key: its name alone changes.
  IF TG_OP = 'UPDATE'
    AND TG_TABLE_NAME <> 'audit_events'
    AND current_setting('tableurdb.rename_rows', true) = 'on'
    AND tableurdb_role_owns_store(current_user) THEN
    IF to_jsonb(NEW) - 'row_id' - 'record_id'
      = to_jsonb(OLD) - 'row_id' - 'record_id' THEN
      RETURN NEW;
    END IF;
    IF TG_TABLE_NAME = 'external_write_steps'
      AND to_jsonb(NEW) #- '{detail,rowId}'
        = to_jsonb(OLD) #- '{detail,rowId}' THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'Audit immutable';
END;
$$;

-- A seal follows its row too, by way of the entry that tells it (two rows may
-- take each other's key), and ends with a row that is gone.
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
  IF (TG_OP = 'DELETE'
      OR to_jsonb(NEW) - 'row_id' = to_jsonb(OLD) - 'row_id')
     AND EXISTS (
       SELECT 1
         FROM external_status_events e
        WHERE e.table_id = OLD.table_id AND e.action = 'rekeyed'
          AND CASE WHEN TG_OP = 'DELETE' THEN
                e.detail ->> 'from' = OLD.row_id
              ELSE
                (e.detail ->> 'from' = OLD.row_id AND e.id::text = NEW.row_id)
                OR (e.id::text = OLD.row_id AND e.row_id = NEW.row_id)
              END
          AND e.xmin = pg_current_xact_id()::xid
     ) THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'Row locked';
END;
$$;
