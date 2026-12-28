-- A public link may show a dashboard (ADR 0265): its figures, its charts and
-- its pivot tables, and no list of rows. A link shows one thing: a view, a
-- whole base, or a dashboard.
ALTER TABLE delegated_accesses
  ADD COLUMN dashboard_id uuid REFERENCES dashboards(id) ON DELETE CASCADE;

CREATE INDEX delegated_accesses_dashboard
  ON delegated_accesses (dashboard_id) WHERE dashboard_id IS NOT NULL;

ALTER TABLE delegated_accesses
  DROP CONSTRAINT delegated_accesses_link,
  DROP CONSTRAINT delegated_accesses_link_only;

ALTER TABLE delegated_accesses
  ADD CONSTRAINT delegated_accesses_link
  CHECK (kind <> 'link' OR (
    num_nonnulls(view_id, base_id, dashboard_id) = 1
    AND allow_copy IS NOT NULL
    AND password_failures IS NOT NULL
    AND password_failures >= 0
    AND password_failures < 10
  )),
  ADD CONSTRAINT delegated_accesses_link_only
  CHECK (kind = 'link' OR (
    base_id IS NULL
    AND dashboard_id IS NULL
    AND allow_copy IS NULL
    AND embed_origins IS NULL
    AND password_hash IS NULL
    AND password_failures IS NULL
    AND password_locked_until IS NULL
  ));
