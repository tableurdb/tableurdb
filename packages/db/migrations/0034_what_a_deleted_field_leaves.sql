-- A field deleted for good leaves its name to no other field of its table (ADR
-- 0281): the history, a row in the trash, a column of a client's side table
-- still hold its values under it.
CREATE TABLE former_fields (
    table_id uuid NOT NULL,
    name text NOT NULL,
    -- The column it had, which a side table keeps.
    physical_name text NOT NULL,
    -- A column of the client's own: read again, it is the same one, and what
    -- named it was marked when its field was deleted.
    comes_back boolean DEFAULT false NOT NULL,
    CONSTRAINT former_fields_pkey PRIMARY KEY (table_id, name),
    CONSTRAINT former_fields_table_id_fkey FOREIGN KEY (table_id) REFERENCES data_tables(id) ON DELETE CASCADE
);

CREATE FUNCTION tableurdb_keep_former_field() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $_$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF EXISTS (
      SELECT 1 FROM former_fields f
       WHERE f.table_id = NEW.table_id AND f.name = NEW.name
         AND NOT (f.comes_back AND f.physical_name = NEW.physical_name
                  AND NEW.external_type IS NOT NULL AND NOT NEW.external_side)
    ) THEN
      RAISE EXCEPTION 'Name of a deleted field' USING ERRCODE = 'unique_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- With its table, nothing is left to name it.
  INSERT INTO former_fields (table_id, name, physical_name, comes_back)
  SELECT OLD.table_id, OLD.name, OLD.physical_name,
         OLD.external_type IS NOT NULL AND NOT OLD.external_side
   WHERE EXISTS (SELECT 1 FROM data_tables t WHERE t.id = OLD.table_id)
  ON CONFLICT DO NOTHING;
  RETURN OLD;
END;
$_$;

CREATE TRIGGER former_field_refused BEFORE INSERT ON data_columns FOR EACH ROW EXECUTE FUNCTION tableurdb_keep_former_field();
CREATE TRIGGER former_field_kept AFTER DELETE ON data_columns FOR EACH ROW EXECUTE FUNCTION tableurdb_keep_former_field();

-- Those deleted before, as the change trail tells. None comes back: not all that
-- named them was marked.
INSERT INTO former_fields (table_id, name, physical_name)
SELECT DISTINCT ON (e.table_id, e.old_value ->> 'name')
       e.table_id, e.old_value ->> 'name', e.old_value ->> 'physical_name'
  FROM audit_events e
  JOIN data_tables t ON t.id = e.table_id
 WHERE e.action = 'catalog' AND e.catalog_table = 'data_columns'
   AND e.new_value IS NULL
   AND NOT EXISTS (
     SELECT 1 FROM data_columns c
      WHERE c.table_id = e.table_id AND c.name = e.old_value ->> 'name'
   )
 ORDER BY e.table_id, e.old_value ->> 'name', e.occurred_at DESC;

-- It leaves the circuit of its table too: a step waited for a value nobody could
-- give any more.

-- The application reads a circuit and does not write it (ADR 0124). This only
-- takes out a name the table's catalog does not hold, the trash included: what a
-- state lets change is never made wider, and a list left empty lets nothing.
CREATE FUNCTION tableurdb_forget_status_field(target_table uuid, field text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $_$
DECLARE
  said text := current_setting('tableurdb.user_id', true);
  actor uuid;
  circuit status_circuits%ROWTYPE;
  touched integer;
  more integer;
BEGIN
  IF said ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT id INTO actor FROM users WHERE id = said::uuid;
  END IF;
  IF actor IS NULL THEN
    RAISE EXCEPTION 'Audit context required';
  END IF;
  IF field IS NULL OR EXISTS (
    SELECT 1 FROM data_columns c
     WHERE c.table_id = target_table AND c.name = field
  ) THEN
    RAISE EXCEPTION 'Invalid column';
  END IF;
  SELECT * INTO circuit FROM status_circuits WHERE table_id = target_table FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  UPDATE status_states SET writable_fields = array_remove(writable_fields, field)
   WHERE circuit_id = circuit.id AND field = ANY (writable_fields);
  GET DIAGNOSTICS touched = ROW_COUNT;
  UPDATE status_transitions SET require_fields = array_remove(require_fields, field)
   WHERE circuit_id = circuit.id AND field = ANY (require_fields);
  GET DIAGNOSTICS more = ROW_COUNT;
  IF touched + more = 0 THEN
    RETURN;
  END IF;
  INSERT INTO audit_events (user_id, action, table_id, catalog_table, old_value, new_value, source)
  VALUES (
    actor, 'catalog', target_table, 'status_circuits',
    jsonb_build_object('circuit', circuit.key, 'name', circuit.name, 'field', field),
    jsonb_build_object('circuit', circuit.key, 'name', circuit.name),
    'structure'
  );
END;
$_$;

REVOKE ALL ON FUNCTION tableurdb_forget_status_field(target_table uuid, field text) FROM PUBLIC;

-- The names earlier versions left.
UPDATE status_states s
   SET writable_fields = ARRAY(
         SELECT f FROM unnest(s.writable_fields) WITH ORDINALITY AS u(f, place)
          WHERE EXISTS (
            SELECT 1 FROM data_columns c WHERE c.table_id = t.table_id AND c.name = f
          )
          ORDER BY place
       )
  FROM status_circuits t
 WHERE t.id = s.circuit_id AND t.table_id IS NOT NULL
   AND EXISTS (
     SELECT 1 FROM unnest(s.writable_fields) AS f
      WHERE NOT EXISTS (
        SELECT 1 FROM data_columns c WHERE c.table_id = t.table_id AND c.name = f
      )
   );

UPDATE status_transitions s
   SET require_fields = ARRAY(
         SELECT f FROM unnest(s.require_fields) WITH ORDINALITY AS u(f, place)
          WHERE EXISTS (
            SELECT 1 FROM data_columns c WHERE c.table_id = t.table_id AND c.name = f
          )
          ORDER BY place
       )
  FROM status_circuits t
 WHERE t.id = s.circuit_id AND t.table_id IS NOT NULL
   AND EXISTS (
     SELECT 1 FROM unnest(s.require_fields) AS f
      WHERE NOT EXISTS (
        SELECT 1 FROM data_columns c WHERE c.table_id = t.table_id AND c.name = f
      )
   );
