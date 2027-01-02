-- The names the options of a field were given, in the order of the trail's
-- writes (ADR 0311): what the trail or a screen kept under a former name
-- comes back under the one its option has now.
CREATE TABLE option_renames (
    column_id uuid NOT NULL,
    -- Its place among the writes of the trail, taken once the rows are
    -- renamed: what they held before it was written under the former names.
    write_order bigint DEFAULT nextval('audit_events_write_order_seq'::regclass) NOT NULL,
    -- What one change renamed, together: [{"from": …, "to": …}, …].
    renames jsonb NOT NULL,
    -- The names of its list before and after: two options made one are told
    -- from one renamed.
    names_before jsonb NOT NULL,
    names_after jsonb NOT NULL,
    CONSTRAINT option_renames_pkey PRIMARY KEY (column_id, write_order),
    CONSTRAINT option_renames_column_id_fkey FOREIGN KEY (column_id) REFERENCES data_columns(id) ON DELETE CASCADE,
    CONSTRAINT option_renames_renames_check CHECK ((jsonb_typeof(renames) = 'array'::text)),
    CONSTRAINT option_renames_names_check CHECK ((jsonb_typeof(names_before) = 'array'::text) AND (jsonb_typeof(names_after) = 'array'::text))
);
