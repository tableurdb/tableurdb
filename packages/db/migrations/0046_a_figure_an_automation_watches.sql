-- Which side of its value the figure an automation watches was on when it was
-- last read, and when it is read next (ADR 0305).
CREATE TABLE automation_figures (
    automation_id uuid NOT NULL,
    -- Past its value or not; null until it has been read once.
    past boolean,
    read_at timestamp with time zone,
    -- How long its reading took: one that is slow is read less often.
    took_ms integer DEFAULT 0 NOT NULL,
    look_at timestamp with time zone DEFAULT now() NOT NULL,
    -- Since when it could not be read, and when that was said.
    missed_at timestamp with time zone,
    missed_told_at timestamp with time zone,
    CONSTRAINT automation_figures_pkey PRIMARY KEY (automation_id),
    CONSTRAINT automation_figures_automation_id_fkey FOREIGN KEY (automation_id) REFERENCES automations(id) ON DELETE CASCADE,
    CONSTRAINT automation_figures_took_ms_check CHECK ((took_ms >= 0))
);
