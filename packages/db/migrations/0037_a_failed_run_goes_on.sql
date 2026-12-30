-- A run that failed goes on from the action that failed (ADR 0286): where it
-- stopped, and what reading its row again does not tell, are kept for a while.

CREATE TABLE automation_rests (
    run_id uuid NOT NULL,
    automation_id uuid NOT NULL,
    -- The action it stopped at, and the fingerprint of those done before it.
    place jsonb NOT NULL,
    -- Sealed, as what a run that waits keeps.
    context_ciphertext bytea NOT NULL,
    context_nonce bytea NOT NULL,
    kept_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT automation_rests_pkey PRIMARY KEY (run_id),
    CONSTRAINT automation_rests_run_id_fkey FOREIGN KEY (run_id) REFERENCES automation_runs(id) ON DELETE CASCADE,
    CONSTRAINT automation_rests_automation_id_fkey FOREIGN KEY (automation_id) REFERENCES automations(id) ON DELETE CASCADE
);
CREATE INDEX automation_rests_automation_id ON automation_rests USING btree (automation_id, kept_at);
CREATE INDEX automation_rests_kept ON automation_rests USING btree (kept_at);

-- Who had it go on last: it acts as it did, in somebody else's name. And what
-- tells whether another run did since what one that failed has left.
ALTER TABLE automation_runs
    ADD COLUMN taken_up_by uuid,
    -- When it went on last, after a wait or where it had failed.
    ADD COLUMN went_on_at timestamp with time zone,
    -- When this line was last written, by the database's clock.
    ADD COLUMN noted_at timestamp with time zone,
    -- The last action it did: its number, and its number inside a branch or a loop.
    ADD COLUMN reached integer[],
    ADD CONSTRAINT automation_runs_taken_up_by_fkey FOREIGN KEY (taken_up_by) REFERENCES users(id) ON DELETE SET NULL;

-- What else was done on a row since, by the same automation.
CREATE INDEX automation_runs_row ON automation_runs USING btree (automation_id, row_id) WHERE row_id IS NOT NULL;

-- Taken up, it is a run that waits for its turn: at an action, not at a wait.
-- Stopped before it, it is kept again as long as it was to be.
ALTER TABLE automation_waits
    ALTER COLUMN step_id DROP NOT NULL,
    ADD COLUMN place jsonb,
    ADD COLUMN kept_at timestamp with time zone,
    ADD CONSTRAINT automation_waits_somewhere CHECK (num_nonnulls(step_id, place) = 1),
    ADD CONSTRAINT automation_waits_kept CHECK ((place IS NULL) = (kept_at IS NULL));
