-- When a call to an automation's address was last refused for want of the proof
-- it asks (ADR 0288): said to whoever sets the two sides to agree.
ALTER TABLE delegated_accesses
    ADD COLUMN refused_at timestamp with time zone,
    ADD CONSTRAINT delegated_accesses_refused CHECK (refused_at IS NULL OR kind = 'inbound_hook'::text);
