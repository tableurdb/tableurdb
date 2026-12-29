-- A run an automation's wait leaves for later (ADR 0278): its line of the
-- history says it waits, and what it needs to go on is here until it does.

ALTER TYPE automation_run_status ADD VALUE 'waiting';

CREATE TABLE automation_waits (
    run_id uuid NOT NULL,
    automation_id uuid NOT NULL,
    -- The wait it is at, by the name its action bears.
    step_id uuid NOT NULL,
    resume_at timestamp with time zone NOT NULL,
    -- What reading its row again does not tell, sealed: a call's body, what a
    -- script gave, a link's address, the comment or the deletion it is about.
    context_ciphertext bytea NOT NULL,
    context_nonce bytea NOT NULL,
    -- Set once the rest of the run is in the queue, for that moment.
    queued_at timestamp with time zone,
    -- Set once the rest of the run has begun: nothing stops it any more.
    taken_at timestamp with time zone,
    CONSTRAINT automation_waits_pkey PRIMARY KEY (run_id),
    CONSTRAINT automation_waits_run_id_fkey FOREIGN KEY (run_id) REFERENCES automation_runs(id) ON DELETE CASCADE,
    CONSTRAINT automation_waits_automation_id_fkey FOREIGN KEY (automation_id) REFERENCES automations(id) ON DELETE CASCADE
);
CREATE INDEX automation_waits_due ON automation_waits USING btree (resume_at) WHERE queued_at IS NULL;
CREATE INDEX automation_waits_automation_id ON automation_waits USING btree (automation_id);

-- How the run `last_run_at` tells of ended. Runs no longer end in the order
-- they started: the last to start does not say it.
ALTER TABLE automations ADD COLUMN last_run_status automation_run_status;
UPDATE automations a
   SET last_run_status = (
     SELECT r.status FROM automation_runs r
      WHERE r.automation_id = a.id
      ORDER BY r.started_at DESC
      LIMIT 1);

-- A run may end long after it started: failures are counted by their end.
DROP INDEX automation_runs_failed;
CREATE INDEX automation_runs_failed ON automation_runs USING btree (finished_at) WHERE status = 'failed'::automation_run_status;
