-- The code that proves the mailbox a person moves their account to (ADR 0270):
-- one more of the codes mailed to an account, with the address it was sent to.
-- The purpose is compared as text: a value added to a type is not usable in the
-- transaction that adds it.
ALTER TYPE email_otp_purpose ADD VALUE 'address';

ALTER TABLE email_otp_codes
  ADD COLUMN new_address text,
  ADD CONSTRAINT email_otp_codes_new_address CHECK (
    (purpose::text = 'address') = (new_address IS NOT NULL)
  );
