-- When, and by whom, chosen fields of a row last changed (ADR 0274): the
-- date of its last change of price or of status, where the row keeps one for
-- all of its fields. A column of the table holds each, under the reserved
-- prefix, so that the trail and a locked row leave it out by its name.

-- Its arguments go by three: the column, what it keeps (`at`, `by`), and the
-- fields followed, parted by commas (a field's name holds none).
CREATE FUNCTION tableurdb_stamp_fields() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  actor uuid;
  written jsonb := to_jsonb(NEW);
  held jsonb := '{}';
  stamps jsonb := '{}';
  -- An empty choice, or a box nobody ticked, is a field left empty.
  nothing CONSTANT jsonb := '["", [], false, null]';
  was jsonb;
  is_now jsonb;
  moved boolean;
  field text;
  i int := 0;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    held := to_jsonb(OLD);
  END IF;
  -- A deleted row that comes back brings what the trail kept of it.
  IF TG_OP = 'INSERT' AND current_setting('tableurdb.source', true) = 'restore' THEN
    RETURN NEW;
  END IF;
  -- A row put back as it was keeps the dates it is given; a conversion, or
  -- an option's new name, changes what a field is, not what somebody wrote.
  IF coalesce(current_setting('tableurdb.keep_row_state', true), '') = 'on'
     OR coalesce(current_setting('tableurdb.keep_stamps', true), '') = 'on'
     OR nullif(current_setting('tableurdb.converting', true), '') IS NOT NULL THEN
    IF TG_OP = 'INSERT' THEN
      RETURN NEW;
    END IF;
    WHILE i < TG_NARGS LOOP
      stamps := stamps || jsonb_build_object(TG_ARGV[i], held->TG_ARGV[i]);
      i := i + 3;
    END LOOP;
    RETURN jsonb_populate_record(NEW, stamps);
  END IF;
  BEGIN
    actor := nullif(current_setting('tableurdb.user_id', true), '')::uuid;
  EXCEPTION
    WHEN invalid_text_representation THEN
      actor := NULL;
  END;
  WHILE i < TG_NARGS LOOP
    moved := false;
    FOREACH field IN ARRAY string_to_array(TG_ARGV[i + 2], ',') LOOP
      was := coalesce(held->field, 'null');
      is_now := coalesce(written->field, 'null');
      IF was IS DISTINCT FROM is_now
         AND NOT (nothing @> jsonb_build_array(was) AND nothing @> jsonb_build_array(is_now)) THEN
        moved := true;
        EXIT;
      END IF;
    END LOOP;
    -- Never what a write says of it: what was held, or now.
    stamps := stamps || jsonb_build_object(
      TG_ARGV[i],
      CASE
        WHEN NOT moved THEN held->TG_ARGV[i]
        WHEN TG_ARGV[i + 1] = 'by' THEN to_jsonb(actor)
        ELSE to_jsonb(now())
      END
    );
    i := i + 3;
  END LOOP;
  RETURN jsonb_populate_record(NEW, stamps);
END;
$$;

-- Gives a table the stamps it is told, and no other: the whole list at each
-- call, so that adding a field, deleting it, putting it back or copying its
-- table all end the same way. Each: {"column", "keeps", "fields"}, the last
-- empty for one that waits for a link its table does not have yet.
CREATE FUNCTION tableurdb_set_stamps(tbl text, wanted text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $_$
DECLARE
  stamps jsonb := wanted::jsonb;
  item jsonb;
  col text;
  keeps text;
  followed text[];
  field text;
  arguments text := '';
  owned regclass;
BEGIN
  PERFORM tableurdb_assert_table_name(tbl);
  owned := to_regclass(quote_ident(tbl));
  IF owned IS NULL OR jsonb_typeof(stamps) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid column';
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(stamps) LOOP
    col := item->>'column';
    keeps := item->>'keeps';
    IF keeps IS NULL OR keeps NOT IN ('at', 'by')
       OR col IS NULL OR length(col) > 63
       OR col !~ ('^tableurdb_' || keeps || '_[a-z0-9_]+$') THEN
      RAISE EXCEPTION 'Invalid column name';
    END IF;
    IF jsonb_typeof(item->'fields') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'Invalid column';
    END IF;
    SELECT coalesce(array_agg(value), '{}') INTO followed
      FROM jsonb_array_elements_text(item->'fields');
    FOREACH field IN ARRAY followed LOOP
      PERFORM tableurdb_assert_field_column(field);
      IF NOT EXISTS (
        SELECT 1 FROM pg_attribute
         WHERE attrelid = owned AND attname = field AND attnum > 0 AND NOT attisdropped
      ) THEN
        RAISE EXCEPTION 'Invalid column';
      END IF;
    END LOOP;
    EXECUTE format(
      'ALTER TABLE %I ADD COLUMN IF NOT EXISTS %I %s',
      tbl, col, CASE keeps WHEN 'at' THEN 'timestamptz' ELSE 'uuid' END
    );
    arguments := arguments
      || CASE WHEN arguments = '' THEN '' ELSE ', ' END
      || format('%L, %L, %L', col, keeps, array_to_string(followed, ','));
  END LOOP;
  FOR col IN
    SELECT a.attname FROM pg_attribute a
     WHERE a.attrelid = owned AND a.attnum > 0 AND NOT a.attisdropped
       AND a.attname ~ '^tableurdb_(at|by)_'
       AND NOT EXISTS (
         SELECT 1 FROM jsonb_array_elements(stamps) s WHERE s->>'column' = a.attname
       )
  LOOP
    EXECUTE format('ALTER TABLE %I DROP COLUMN %I', tbl, col);
  END LOOP;
  EXECUTE format('DROP TRIGGER IF EXISTS tableurdb_stamp_fields ON %I', tbl);
  IF arguments <> '' THEN
    EXECUTE format(
      'CREATE TRIGGER tableurdb_stamp_fields BEFORE INSERT OR UPDATE ON %I '
      || 'FOR EACH ROW EXECUTE FUNCTION tableurdb_stamp_fields(%s)',
      tbl, arguments
    );
  END IF;
END;
$_$;

-- It acts as the owner of the tables: for the application's role alone.
REVOKE ALL ON FUNCTION tableurdb_set_stamps(tbl text, wanted text) FROM PUBLIC;

-- A view sorted by such a date takes an index, as by any field: what has
-- waited the longest is what it is asked for.
CREATE OR REPLACE FUNCTION tableurdb_sort_index_target(tbl text, col text, direction text) RETURNS text
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  sql_type regtype;
  value text;
BEGIN
  PERFORM tableurdb_assert_table_name(tbl);
  IF col IS NULL OR length(col) > 63 OR col !~ '^tableurdb_at_[a-z0-9_]+$' THEN
    PERFORM tableurdb_assert_field_column(col);
  END IF;
  IF left(tbl, 2) <> 't_' THEN
    RAISE EXCEPTION 'Invalid table name';
  END IF;
  IF direction IS NULL OR direction NOT IN ('asc', 'desc') THEN
    RAISE EXCEPTION 'Invalid index';
  END IF;
  SELECT a.atttypid::regtype INTO sql_type
    FROM pg_attribute a
   WHERE a.attrelid = to_regclass('public.' || quote_ident(tbl))
     AND a.attname = col AND a.attnum > 0 AND NOT a.attisdropped;
  IF sql_type = 'text'::regtype THEN
    value := format('lower(left(nullif(%I, %L), 500))', col, '');
  ELSIF sql_type IN ('numeric'::regtype, 'date'::regtype, 'timestamptz'::regtype) THEN
    value := format('%I', col);
  ELSIF sql_type = 'boolean'::regtype THEN
    value := format('(CASE WHEN %I THEN 1 ELSE 0 END)', col);
  ELSE
    RAISE EXCEPTION 'Invalid column';
  END IF;
  RETURN format(
    'ON public.%I (%s%s, "tableurdb_position", "tableurdb_seq")',
    tbl, value, CASE WHEN direction = 'desc' THEN ' DESC NULLS LAST' ELSE '' END
  );
END;
$$;
