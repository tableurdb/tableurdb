-- What a program created through the API under a key it chose, so that the
-- same request sent again answers the same rows and makes none twice (ADR
-- 0247). Kept a day. The key and the request are kept as digests alone. For
-- a client's table, `write_ids` are the writes whose trail says whether its
-- database kept them.
CREATE TABLE api_creations (
    user_id uuid NOT NULL,
    key_hash text NOT NULL,
    request_hash text NOT NULL,
    row_ids text[] NOT NULL,
    write_ids uuid[],
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT api_creations_pkey PRIMARY KEY (user_id, key_hash),
    CONSTRAINT api_creations_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX api_creations_created_at ON api_creations USING btree (created_at);
