-- An automation's actions as the trail keeps them. A call's address already
-- lost what follows its `?`, often a key; the address a file is read from is
-- now kept alike. A chat's address is a key from its path on (whoever has it
-- writes in the channel), and keeps its host alone. A call's headers stay
-- there by name (ADR 0223). The steps an action holds are kept the same way,
-- whatever the action.
CREATE OR REPLACE FUNCTION tableurdb_trail_calls(actions jsonb)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  result jsonb := '[]'::jsonb;
  item jsonb;
  nested text;
BEGIN
  IF actions IS NULL OR jsonb_typeof(actions) <> 'array' THEN
    RETURN actions;
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(actions)
  LOOP
    IF jsonb_typeof(item -> 'url') = 'string' THEN
      item := jsonb_set(item, '{url}', to_jsonb(CASE
        WHEN item ->> 'type' IN ('send_slack', 'send_teams')
          THEN coalesce(substring(item ->> 'url' FROM '^https://[^/?#]*'), '')
            || '/…'
        ELSE tableurdb_trail_address(item ->> 'url')
      END));
    END IF;
    IF item ? 'headers' THEN
      item := jsonb_set(item, '{headers}', CASE
        WHEN jsonb_typeof(item -> 'headers') = 'object' THEN (
          SELECT coalesce(jsonb_object_agg(name, ''), '{}'::jsonb)
            FROM jsonb_object_keys(item -> 'headers') AS name
        )
        ELSE '{}'::jsonb
      END);
    END IF;
    FOREACH nested IN ARRAY ARRAY['then', 'otherwise', 'actions']
    LOOP
      IF jsonb_typeof(item -> nested) = 'array' THEN
        item := jsonb_set(
          item,
          ARRAY[nested],
          tableurdb_trail_calls(item -> nested)
        );
      END IF;
    END LOOP;
    result := result || jsonb_build_array(item);
  END LOOP;
  RETURN result;
END;
$$;
