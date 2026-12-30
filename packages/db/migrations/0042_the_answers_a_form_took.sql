-- The answers a form's links took (ADR 0291): a form that takes so many, or
-- one from each person, counts them as it writes one.
CREATE TABLE form_answers (
    id uuid DEFAULT tableurdb_uuidv7() NOT NULL,
    view_id uuid NOT NULL,
    -- Its row, as its table names it: one deleted gives its place back.
    row_id text NOT NULL,
    -- Who answered, where the link asked that they sign in.
    user_id uuid,
    -- For a client's table, the write of the trail, which says whether its
    -- database kept it.
    write_id uuid,
    answered_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT form_answers_pkey PRIMARY KEY (id),
    CONSTRAINT form_answers_view_id_fkey FOREIGN KEY (view_id) REFERENCES views(id) ON DELETE CASCADE,
    CONSTRAINT form_answers_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX form_answers_view ON form_answers USING btree (view_id);
CREATE INDEX form_answers_user ON form_answers USING btree (user_id, view_id) WHERE (user_id IS NOT NULL);

-- Those taken before, as the trails tell, through the links still kept. A link
-- opened by who is not signed in writes in its maker's name: they are not named
-- as one who answered, or its form would take none of theirs.
INSERT INTO form_answers (view_id, row_id, user_id, answered_at)
SELECT l.view_id, e.record_id::text,
       CASE WHEN l.signed_in_only AND e.user_id <> l.author_id
            THEN e.user_id END, e.occurred_at
  FROM delegated_accesses l
  JOIN audit_events e ON e.source = 'form:' || l.id::text
 WHERE l.kind = 'link' AND l.view_id IS NOT NULL
   AND e.action = 'insert' AND e.record_id IS NOT NULL;

INSERT INTO form_answers (view_id, row_id, user_id, write_id, answered_at)
SELECT l.view_id, w.row_id,
       CASE WHEN l.signed_in_only AND w.user_id <> l.author_id
            THEN w.user_id END, w.id, w.requested_at
  FROM delegated_accesses l
  JOIN external_writes w ON w.source = 'form:' || l.id::text
 WHERE l.kind = 'link' AND l.view_id IS NOT NULL
   AND w.action = 'insert' AND w.row_id IS NOT NULL;
