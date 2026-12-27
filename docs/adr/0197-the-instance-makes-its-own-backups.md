# 0197 — The instance makes its own backups

- Status: Accepted (amends 0160); amended by 0251
- Date: 2026-12-12

## Context

`scripts/backup.sh` runs on the host. Whoever wanted a backup each night
needed an account on that host, its crontab, and the repository's scripts
beside the Compose files. Administration showed what the script reported,
and an alert when nothing came: it could say that no backup was made, and
make none.

The application could not do it by itself without harm. It answers the
network; a backup holds everything the instance knows. Were the
application broken into, what it can read would leave with the rest, and
what it can write would be erased first: a backup is kept for that day.

## Decision

- **A service of its own makes the backups**, `backup` in
  `docker/compose.yml`: the same image, under another command
  (`anygriddb backups serve`). It listens to nothing. It reads the
  volumes of files and of certificates, which it cannot write, and it
  alone has the volume backups go to. The application has neither that
  volume nor the password the database is dumped with.
- **The two speak through the database.** An administrator's schedule is
  a setting; a backup asked for at once is a row the service takes. The
  service says there that it is up, the room left, what keeps it from
  working, and how each backup ended. Why one failed is a code; what
  `pg_dump` said stays in the service's log.
- **Nothing is scheduled until someone does it.** Every day or every
  week, at an hour of a time zone kept with it. An hour missed because
  the machine was off is made up once, when it is back. A backup that
  failed is told to the administrators and waits for the next hour.
- **It is the folder `scripts/backup.sh` makes**, file for file, its
  sums included, and `scripts/restore.sh` reads both. A backup is made
  in a hidden folder, renamed once whole; one that stops leaves nothing.
- **Encrypted to an age public key, if one is given.** The private one
  is never asked for. Backups older than the days chosen are removed
  after a backup has succeeded, never after one that failed, and only
  those of this stack.
- **The operator has the last word.** `BACKUP_AGE_RECIPIENT` and
  `BACKUP_KEEP_DAYS` in `docker/.env` win over Administration, which
  shows them and cannot change them. Without them, an administrator's
  account taken over could seal the backups to come to a key nobody else
  has, or shorten what is kept.
- **The database is read as `anygriddb_backup`** (ADR 0160), which now
  has a password: made at the start, kept in a volume only the database
  and this service mount. It reads everything and changes nothing.
- **The image holds `pg_dump`**, from the PostgreSQL image the stack
  runs, and the client library it calls: some 10 MB.
- **A schedule is a promise the alerts hold:** with one set, the first
  backup is awaited from that moment, where an instance without one is
  left alone until a backup is first reported. A weekly schedule is
  given six days more.

## Consequences

- One more process, some 50 MB of memory while it waits.
- A backup is by default on the disk it protects from. The guide says how
  to give it another (`BACKUP_SERVICE_DIR`) and how to take one out.
- The files of an object store outside the stack are not in it, as with
  the script: Administration says so.
- A PostgreSQL of one's own (`compose.managed.yml`) has no such service:
  its provider backs it up, and the image's `pg_dump` may be older than
  its server.

## Rejected

- **A backup by the application itself,** in its queue: it would hold the
  password that reads everything and the folder backups are kept in.
- **A timer on the host that asks the instance whether it is time:** the
  account, the crontab and the scripts are still needed there.
- **Sending backups to a store elsewhere from the same service:** worth
  having, and a decision of its own (whose keys, who may delete).
  `BACKUP_SERVICE_DIR` may already be a mount of one.
