-- What waits for a webhook's address, or is sent again together, stands in one
-- line for each webhook (ADR 0283): one job takes them from it, in the order
-- things happened, instead of a job for each.
ALTER TABLE deliveries
    ADD COLUMN in_line boolean DEFAULT false NOT NULL,
    ADD CONSTRAINT deliveries_in_line CHECK (NOT in_line OR (status = 'pending'::text AND webhook_id IS NOT NULL AND next_attempt_at IS NULL));
CREATE INDEX deliveries_line ON deliveries USING btree (webhook_id, created_at, id)
    WHERE in_line;

-- What a webhook gave up and may send again is counted, listed and sent again
-- without reading all that it did send.
CREATE INDEX deliveries_given_up ON deliveries USING btree (webhook_id, created_at)
    WHERE (status = 'failed'::text AND payload IS NOT NULL AND event <> 'test'::text);
