-- A run about a row, from before its first action until its line is written: one
-- that had failed on that row waits for it to end before it goes on (ADR 0286).
CREATE TABLE automation_runs_begun (
    id uuid DEFAULT tableurdb_uuidv7() NOT NULL,
    automation_id uuid NOT NULL,
    row_id text NOT NULL,
    begun_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT automation_runs_begun_pkey PRIMARY KEY (id),
    CONSTRAINT automation_runs_begun_automation_id_fkey FOREIGN KEY (automation_id) REFERENCES automations(id) ON DELETE CASCADE
);
CREATE INDEX automation_runs_begun_row ON automation_runs_begun USING btree (automation_id, row_id);
