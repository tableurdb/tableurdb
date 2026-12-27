-- What follows `?` in an address often is a key. The change trail kept none of
-- it for a webhook, and did not say so: an address put back from it called
-- without its key. It kept all of it for an automation's call. Both are now kept
-- alike: the address up to the `?`, and a mark that something followed.
CREATE FUNCTION tableurdb_trail_address(address text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE WHEN strpos(address, '?') > 0
    THEN split_part(address, '?', 1) || '?…'
    ELSE address END;
$$;

-- An automation's actions as the trail keeps them: a call's address as above,
-- and its headers by name alone (ADR 0223), those of a branch and a loop
-- included.
CREATE FUNCTION tableurdb_trail_calls(actions jsonb)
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
    IF item ->> 'type' = 'call_webhook' THEN
      IF jsonb_typeof(item -> 'url') = 'string' THEN
        item := jsonb_set(
          item,
          '{url}',
          to_jsonb(tableurdb_trail_address(item ->> 'url'))
        );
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
    END IF;
    FOREACH nested IN ARRAY CASE item ->> 'type'
      WHEN 'branch' THEN ARRAY['then', 'otherwise']
      WHEN 'for_each' THEN ARRAY['actions']
      ELSE ARRAY[]::text[]
    END
    LOOP
      IF item ? nested THEN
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

CREATE OR REPLACE FUNCTION audit_catalog()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  actor uuid;
  reason text;
  origin text;
  subject uuid;
  payload jsonb;
  old_payload jsonb;
  new_payload jsonb;
BEGIN
  IF current_setting('tableurdb.migrate', true) = 'on'
    AND tableurdb_role_owns_store(session_user) THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  BEGIN
    actor := nullif(current_setting('tableurdb.user_id', true), '')::uuid;
  EXCEPTION
    WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Audit context required';
  END;
  IF actor IS NULL THEN
    RAISE EXCEPTION 'Audit context required';
  END IF;

  reason := nullif(current_setting('tableurdb.reason', true), '');
  origin := left(nullif(current_setting('tableurdb.source', true), ''), 80);

  IF TG_OP = 'DELETE' THEN
    payload := to_jsonb(OLD);
    old_payload := payload;
    new_payload := NULL;
  ELSIF TG_OP = 'UPDATE' THEN
    payload := to_jsonb(NEW);
    old_payload := to_jsonb(OLD);
    new_payload := payload;
  ELSE
    payload := to_jsonb(NEW);
    old_payload := NULL;
    new_payload := payload;
  END IF;

  -- A source's passwords, even encrypted, never enter the audit trail,
  -- nor the secret the ids of its rows without a key are keyed with.
  IF TG_TABLE_NAME = 'sources' THEN
    old_payload := old_payload - 'password_ciphertext' - 'password_nonce'
      - 'replica_password_ciphertext' - 'replica_password_nonce'
      - 'content_secret';
    new_payload := new_payload - 'password_ciphertext' - 'password_nonce'
      - 'replica_password_ciphertext' - 'replica_password_nonce'
      - 'content_secret';
  END IF;
  -- Nor a delegated access's secret (ADR 0131), nor a link's password,
  -- even hashed.
  IF TG_TABLE_NAME = 'delegated_accesses' THEN
    old_payload := old_payload - 'secret_hash' - 'password_hash';
    new_payload := new_payload - 'secret_hash' - 'password_hash';
  END IF;
  -- Invitations: never the link token, nor the address invited. The
  -- trail names people by their account, and is kept when one is erased;
  -- an invitation taken becomes a role, which names its account.
  IF TG_TABLE_NAME = 'invitations' THEN
    old_payload := old_payload - 'token_hash' - 'email';
    new_payload := new_payload - 'token_hash' - 'email';
  END IF;
  -- Webhooks: never sealed secrets or headers; the address without what
  -- follows its `?`.
  IF TG_TABLE_NAME = 'webhooks' THEN
    old_payload := old_payload - 'secret_ciphertext' - 'secret_nonce'
      - 'headers_ciphertext' - 'headers_nonce';
    new_payload := new_payload - 'secret_ciphertext' - 'secret_nonce'
      - 'headers_ciphertext' - 'headers_nonce';
    IF old_payload ? 'target' THEN
      old_payload := jsonb_set(
        old_payload,
        '{target}',
        to_jsonb(tableurdb_trail_address(old_payload ->> 'target'))
      );
    END IF;
    IF new_payload ? 'target' THEN
      new_payload := jsonb_set(
        new_payload,
        '{target}',
        to_jsonb(tableurdb_trail_address(new_payload ->> 'target'))
      );
    END IF;
  END IF;
  -- Automations: never the sealed secrets of its scripts. Their names and
  -- hosts stay: `secrets`. A call keeps its address as a webhook does, and
  -- the names of its headers, never their values.
  IF TG_TABLE_NAME = 'automations' THEN
    old_payload := old_payload - 'secrets_ciphertext' - 'secrets_nonce';
    new_payload := new_payload - 'secrets_ciphertext' - 'secrets_nonce';
    IF old_payload ? 'actions' THEN
      old_payload := jsonb_set(
        old_payload,
        '{actions}',
        tableurdb_trail_calls(old_payload -> 'actions')
      );
    END IF;
    IF new_payload ? 'actions' THEN
      new_payload := jsonb_set(
        new_payload,
        '{actions}',
        tableurdb_trail_calls(new_payload -> 'actions')
      );
    END IF;
  END IF;

  -- A row template: the fields it fills, never what it puts in them.
  IF TG_TABLE_NAME = 'row_templates' THEN
    old_payload := tableurdb_name_template_fields(old_payload);
    new_payload := tableurdb_name_template_fields(new_payload);
  END IF;

  IF TG_TABLE_NAME = 'data_tables' THEN
    subject := (payload ->> 'id')::uuid;
  ELSIF TG_TABLE_NAME = 'data_columns' THEN
    subject := (payload ->> 'table_id')::uuid;
  ELSIF TG_TABLE_NAME = 'relations' THEN
    subject := (payload ->> 'to_table_id')::uuid;
  ELSIF TG_TABLE_NAME = 'attributions' AND payload ->> 'scope' = 'table' THEN
    subject := (payload ->> 'scope_id')::uuid;
  ELSIF TG_TABLE_NAME IN (
    'external_watches', 'external_syncs',
    'webhooks', 'automations', 'views', 'row_templates'
  ) THEN
    subject := (payload ->> 'table_id')::uuid;
  ELSIF TG_TABLE_NAME = 'delegated_accesses' THEN
    -- A feed and a view's link pin the view's table, an inbound secret its
    -- automation's; a token, or a whole base's link, no single table.
    IF payload ->> 'view_id' IS NOT NULL THEN
      SELECT table_id INTO subject FROM views WHERE id = (payload ->> 'view_id')::uuid;
    ELSIF payload ->> 'automation_id' IS NOT NULL THEN
      SELECT table_id INTO subject FROM automations
       WHERE id = (payload ->> 'automation_id')::uuid;
    ELSE
      subject := NULL;
    END IF;
  ELSE
    subject := NULL;
  END IF;

  INSERT INTO audit_events (user_id, action, table_id, record_id, old_value, new_value, reason, source, catalog_table)
  VALUES (actor, 'catalog', subject, NULL, old_payload, new_payload, reason, origin, TG_TABLE_NAME);

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP FUNCTION tableurdb_name_call_headers(jsonb);
