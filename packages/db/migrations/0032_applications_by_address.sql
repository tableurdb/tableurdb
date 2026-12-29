-- An application that introduces itself by an address (ADR 0276) holds no
-- secret: its id is the address, over HTTPS. One an administrator registered
-- keeps an id of ours and the hash of its secret.
ALTER TABLE oauth_clients ALTER COLUMN secret_hash DROP NOT NULL;

ALTER TABLE oauth_clients
    ADD CONSTRAINT oauth_clients_secret_or_address
    CHECK ((secret_hash IS NULL) = (client_id LIKE 'https://%'));
