-- An account a program acts as (ADR 0269): nobody signs in to it, and it goes
-- on when whoever made it leaves. Its address is one no mail reaches, in a
-- domain kept for that (RFC 2606), and no directory holds it.
ALTER TABLE users
  ADD COLUMN program boolean DEFAULT false NOT NULL,
  ADD CONSTRAINT users_program_address CHECK (
    NOT program
    OR (email LIKE '%@programs.invalid' AND scim_user_name IS NULL)
  );
