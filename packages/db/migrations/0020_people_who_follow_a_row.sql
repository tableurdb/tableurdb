-- Who follows what is said of a row (ADR 0257): told of each comment on it,
-- without having spoken there nor been named. Theirs alone, off the trail as
-- their pins are, and gone with the table, the account, or the row once
-- nothing can bring it back.
CREATE TABLE row_followers (
    table_id uuid NOT NULL,
    row_id text NOT NULL,
    user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT row_followers_pkey PRIMARY KEY (table_id, row_id, user_id),
    CONSTRAINT row_followers_table_id_fkey FOREIGN KEY (table_id) REFERENCES data_tables(id) ON DELETE CASCADE,
    CONSTRAINT row_followers_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX row_followers_user_id ON row_followers USING btree (user_id);
