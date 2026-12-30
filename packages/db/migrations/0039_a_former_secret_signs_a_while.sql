-- The secrets a webhook signed with before (ADR 0287). Each signs beside the
-- one that took its place until its time is up, so that whoever checks the
-- calls has until then to be given the new one.
CREATE TABLE webhook_former_secrets (
    id uuid DEFAULT tableurdb_uuidv7() NOT NULL,
    webhook_id uuid NOT NULL,
    secret_ciphertext bytea NOT NULL,
    secret_nonce bytea NOT NULL,
    signs_until timestamp with time zone NOT NULL,
    CONSTRAINT webhook_former_secrets_pkey PRIMARY KEY (id),
    CONSTRAINT webhook_former_secrets_webhook_id_fkey FOREIGN KEY (webhook_id) REFERENCES webhooks(id) ON DELETE CASCADE
);
CREATE INDEX webhook_former_secrets_webhook_id ON webhook_former_secrets USING btree (webhook_id);
