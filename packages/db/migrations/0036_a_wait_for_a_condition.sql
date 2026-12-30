-- A wait that is over once its row meets a condition (ADR 0285): the row it is
-- about, by which a change of that row finds it; when its condition was last
-- read, since a day that goes by or another table's row may meet it too; and
-- whether it was met, which the run's history says.
ALTER TABLE automation_waits
    ADD COLUMN row_id text,
    ADD COLUMN looked_at timestamp with time zone DEFAULT now() NOT NULL,
    ADD COLUMN met boolean DEFAULT false NOT NULL;
UPDATE automation_waits w
   SET row_id = r.row_id
  FROM automation_runs r
 WHERE r.id = w.run_id;
CREATE INDEX automation_waits_row_id ON automation_waits USING btree (row_id) WHERE taken_at IS NULL;
