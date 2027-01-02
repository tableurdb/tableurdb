-- A status circuit saved while someone takes a step (ADR 0124): no row is
-- left in a state taken away. The save waited for the steps under way only
-- when a state that seals was loosened; it now waits for them each time, and
-- the next ones wait for it. The rest of the function is as it was.
--
-- A table already left with such rows is put right from its circuit's page,
-- which asks where they go: a state the circuit no longer has may be moved
-- from, as one that goes.
CREATE OR REPLACE FUNCTION tableurdb_save_status_circuit(target_table uuid, definition jsonb, remap jsonb) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $_$
DECLARE
  said text := current_setting('tableurdb.user_id', true);
  actor uuid;
  grid data_tables%ROWTYPE;
  former status_circuits%ROWTYPE;
  moves jsonb := coalesce(remap, '{}'::jsonb);
  states jsonb := definition -> 'states';
  steps jsonb := definition -> 'steps';
  pair record;
  sealed record;
  held bigint;
  new_id uuid;
  st jsonb;
  tr jsonb;
  new_state uuid;
  new_tr uuid;
  ids jsonb := '{}'::jsonb;
  place integer := 0;
  given text;
  first_before text;
  first_after text;
  was_sealing text[];
  first_sealed boolean;
BEGIN
  IF said ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT id INTO actor FROM users WHERE id = said::uuid;
  END IF;
  IF actor IS NULL THEN
    RAISE EXCEPTION 'Audit context required';
  END IF;
  SELECT * INTO grid FROM data_tables WHERE id = target_table FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Table not found';
  END IF;
  -- A client's rows are named by their key: a table without one has no
  -- states to keep.
  IF grid.storage = 'external'
     AND coalesce(jsonb_array_length(grid.external_key), 0) = 0 THEN
    RAISE EXCEPTION 'Invalid status';
  END IF;

  -- The definition's shape: 1 to 30 states, one of them the first, keys
  -- each once and written as a key is, at most 60 steps between them.
  IF jsonb_typeof(states) IS DISTINCT FROM 'array'
     OR jsonb_array_length(states) NOT BETWEEN 1 AND 30
     OR jsonb_typeof(steps) IS DISTINCT FROM 'array'
     OR jsonb_array_length(steps) > 60
     OR jsonb_typeof(moves) <> 'object'
     OR coalesce(btrim(definition ->> 'name'), '') = ''
     OR char_length(definition ->> 'name') > 60 THEN
    RAISE EXCEPTION 'Invalid status';
  END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(states) s
       WHERE (s ->> 'initial')::boolean) <> 1
     OR (SELECT count(DISTINCT s ->> 'key') FROM jsonb_array_elements(states) s)
        <> jsonb_array_length(states)
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(states) s
        WHERE NOT (s ->> 'key') ~ '^[a-z][a-z0-9_]{0,63}$'
     )
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(steps) t
        WHERE NOT (t ->> 'key') ~ '^[a-z][a-z0-9_]{0,63}$'
           OR NOT EXISTS (
             SELECT 1 FROM jsonb_array_elements(states) s
              WHERE s ->> 'key' = t ->> 'from'
           )
           OR NOT EXISTS (
             SELECT 1 FROM jsonb_array_elements(states) s
              WHERE s ->> 'key' = t ->> 'to'
           )
           OR t ->> 'from' = t ->> 'to'
           OR coalesce(t ->> 'signature', 'none') NOT IN ('none', 'password', 'step_up')
     ) THEN
    RAISE EXCEPTION 'Invalid status';
  END IF;
  FOR pair IN SELECT key, value FROM jsonb_each_text(moves) LOOP
    IF NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(states) s WHERE s ->> 'key' = pair.value
    ) THEN
      RAISE EXCEPTION 'Invalid status';
    END IF;
  END LOOP;

  -- A step under way is not seen until it commits, and would leave its row
  -- in a state taken away meanwhile: the save waits for every step that has
  -- its row, and holds the next ones until it commits. They are where the
  -- table's states are kept, beside the rows for a client's table.
  IF grid.storage = 'external' THEN
    LOCK TABLE external_statuses IN EXCLUSIVE MODE;
  ELSE
    EXECUTE format('LOCK TABLE %I IN EXCLUSIVE MODE', grid.physical_name);
  END IF;

  SELECT * INTO former FROM status_circuits WHERE table_id = target_table FOR UPDATE;
  SELECT s.key INTO first_before
    FROM status_states s
    JOIN status_circuits c ON c.id = s.circuit_id
   WHERE s.is_initial
     AND (c.id = former.id
          OR (former.id IS NULL AND c.table_id IS NULL AND c.key = 'compliance'));
  SELECT coalesce(array_agg(s.key), '{}'), coalesce(bool_or(s.is_initial), false)
    INTO was_sealing, first_sealed
    FROM status_states s
    JOIN status_circuits c ON c.id = s.circuit_id
   WHERE s.seal
     AND (c.id = former.id
          OR (former.id IS NULL AND c.table_id IS NULL AND c.key = 'compliance'));
  IF former.id IS NOT NULL THEN
    -- A sealed row stays sealed: never moved, and its state stays a sealed
    -- one that neither writes nor deletes.
    FOR sealed IN
      SELECT key FROM status_states WHERE circuit_id = former.id AND seal
    LOOP
      IF moves ? sealed.key THEN
        RAISE EXCEPTION 'Row locked';
      END IF;
      IF grid.storage = 'external' THEN
        -- Only a row a step sealed, or is sealing: one shown sealed on
        -- values nothing sealed may leave (an earlier version let it in).
        SELECT count(*) INTO held FROM external_statuses
         WHERE table_id = target_table AND status = sealed.key
           AND (fingerprint IS NOT NULL OR fenced_from IS NOT NULL);
      ELSE
        EXECUTE format('SELECT count(*) FROM %I WHERE "tableurdb_status" = $1', grid.physical_name)
          INTO held USING sealed.key;
      END IF;
      IF held > 0 AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(states) s
         WHERE s ->> 'key' = sealed.key
           AND (s ->> 'seal')::boolean
           AND NOT (s ->> 'writable')::boolean
           AND NOT (s ->> 'delete')::boolean
      ) THEN
        RAISE EXCEPTION 'Row locked';
      END IF;
    END LOOP;
    DELETE FROM status_circuits WHERE id = former.id;
  END IF;

  INSERT INTO status_circuits (table_id, key, name, system, duplicated_from_id)
  VALUES (target_table, 'custom', btrim(definition ->> 'name'), false, NULL)
  RETURNING id INTO new_id;

  FOR st IN SELECT value FROM jsonb_array_elements(states) LOOP
    INSERT INTO status_states (
      circuit_id, key, label, is_initial, row_writable, writable_fields,
      allow_delete, seal, position
    ) VALUES (
      new_id, st ->> 'key', left(btrim(st ->> 'label'), 100),
      (st ->> 'initial')::boolean, (st ->> 'writable')::boolean,
      CASE
        WHEN jsonb_typeof(st -> 'writableFields') = 'array'
          THEN ARRAY(SELECT jsonb_array_elements_text(st -> 'writableFields'))
        ELSE NULL
      END,
      (st ->> 'delete')::boolean, (st ->> 'seal')::boolean, place
    ) RETURNING id INTO new_state;
    ids := ids || jsonb_build_object(st ->> 'key', new_state::text);
    place := place + 1;
  END LOOP;

  place := 0;
  FOR tr IN SELECT value FROM jsonb_array_elements(steps) LOOP
    INSERT INTO status_transitions (
      circuit_id, from_state_id, to_state_id, key, label,
      require_reason, require_fields, signature, four_eyes, position
    ) VALUES (
      new_id, (ids ->> (tr ->> 'from'))::uuid, (ids ->> (tr ->> 'to'))::uuid,
      tr ->> 'key', left(btrim(tr ->> 'label'), 100),
      coalesce((tr ->> 'reason')::boolean, false),
      coalesce(ARRAY(SELECT jsonb_array_elements_text(tr -> 'fields')), '{}'),
      coalesce(tr ->> 'signature', 'none'),
      coalesce((tr ->> 'fourEyes')::boolean, false),
      place
    ) RETURNING id INTO new_tr;
    FOR given IN SELECT jsonb_array_elements_text(coalesce(tr -> 'roles', '[]')) LOOP
      INSERT INTO status_transition_grants (transition_id, role_key)
      VALUES (new_tr, given);
    END LOOP;
    FOR given IN SELECT jsonb_array_elements_text(coalesce(tr -> 'madeRoles', '[]')) LOOP
      INSERT INTO status_transition_grants (transition_id, made_role_id)
      VALUES (new_tr, given::uuid);
    END LOOP;
    place := place + 1;
  END LOOP;

  -- A new row starts in the first state. Said only when it changes: the
  -- table waits for whoever reads it.
  SELECT s ->> 'key' INTO first_after
    FROM jsonb_array_elements(states) s WHERE (s ->> 'initial')::boolean;
  IF grid.storage <> 'external' AND first_after IS DISTINCT FROM first_before THEN
    EXECUTE format(
      'ALTER TABLE %I ALTER COLUMN "tableurdb_status" SET DEFAULT %L',
      grid.physical_name, first_after
    );
  END IF;

  -- A client's row is shown sealed only on values a step sealed. Its
  -- first state, which every row with no entry is in, does not start to
  -- seal; and no row is left in a state that seals without its seal:
  -- neither one a state that held it is made to seal, nor one moved
  -- there. A row a step is sealing (fenced) is its step's; one an earlier
  -- version left so is left as it was.
  IF grid.storage = 'external' AND (
    (NOT first_sealed AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(states) s
       WHERE (s ->> 'initial')::boolean AND (s ->> 'seal')::boolean
    ))
    OR EXISTS (
      SELECT 1 FROM external_statuses e
        JOIN jsonb_array_elements(states) s
          ON s ->> 'key' = coalesce(moves ->> e.status, e.status)
       WHERE e.table_id = target_table
         AND (s ->> 'seal')::boolean
         AND NOT e.status = ANY (was_sealing)
         AND e.fingerprint IS NULL
         AND e.fenced_from IS NULL
    )
  ) THEN
    RAISE EXCEPTION 'State holds rows';
  END IF;

  PERFORM set_config('tableurdb.action', 'remap', true);
  FOR pair IN SELECT key, value FROM jsonb_each_text(moves) LOOP
    IF grid.storage = 'external' THEN
      -- Each entry moved is a step on its row's own trail, as a row of
      -- TableurDB's is on the change trail: who saved the circuit, and from
      -- which state to which. A sealed state is never moved (above).
      WITH moved AS (
        UPDATE external_statuses SET status = pair.value, version = version + 1
         WHERE table_id = target_table AND status = pair.key
        RETURNING row_id, fingerprint
      )
      INSERT INTO external_status_events
        (user_id, table_id, row_id, action, fingerprint, detail, source)
      SELECT actor, target_table, moved.row_id, 'remapped', moved.fingerprint,
             jsonb_build_object('from', pair.key, 'to', pair.value), 'structure'
        FROM moved;
    ELSE
      EXECUTE format('UPDATE %I SET "tableurdb_status" = $1 WHERE "tableurdb_status" = $2', grid.physical_name)
        USING pair.value, pair.key;
    END IF;
  END LOOP;
  PERFORM set_config('tableurdb.action', '', true);

  -- No row is left in a state the circuit does not have. A client's row
  -- with no entry is in the first state, whichever it is; one that a step is
  -- sealing goes back to the state it left if its seal fails.
  IF grid.storage = 'external' THEN
    IF EXISTS (
      SELECT 1 FROM external_statuses
       WHERE table_id = target_table
         AND fenced_from NOT IN (SELECT key FROM status_states WHERE circuit_id = new_id)
    ) THEN
      RAISE EXCEPTION 'Row locked';
    END IF;
    SELECT count(*) INTO held FROM external_statuses
     WHERE table_id = target_table
       AND status NOT IN (SELECT key FROM status_states WHERE circuit_id = new_id);
  ELSE
    EXECUTE format(
      'SELECT count(*) FROM %I WHERE "tableurdb_status" NOT IN (SELECT key FROM status_states WHERE circuit_id = $1)',
      grid.physical_name
    ) INTO held USING new_id;
  END IF;
  IF held > 0 THEN
    RAISE EXCEPTION 'Invalid status';
  END IF;

  INSERT INTO audit_events (user_id, action, table_id, catalog_table, old_value, new_value, source)
  VALUES (
    actor,
    'catalog',
    target_table,
    'status_circuits',
    CASE WHEN former.id IS NULL THEN NULL ELSE jsonb_build_object('circuit', former.key, 'name', former.name) END,
    jsonb_build_object('circuit', 'custom', 'definition', definition, 'remap', moves),
    'structure'
  );
  RETURN new_id;
END;
$_$;
