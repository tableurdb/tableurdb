-- A comment holds files (ADR 0272), named by their keys as a cell names its
-- own: read by whoever reads the comment, and let go when it is deleted. A
-- comment may then say nothing else. The comments that are there hold none.
ALTER TABLE comments
  ADD COLUMN files text[] NOT NULL DEFAULT '{}';

-- A file is asked for by its key: which comments hold it.
CREATE INDEX comments_files ON comments USING gin (files)
  WHERE files <> '{}';
