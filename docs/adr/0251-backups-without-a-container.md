# 0251 — The backup service runs without a container

- Status: Accepted (amends 0239, 0197)
- Date: 2026-12-27
- Amends: 0239 (an install without a container), 0197 (the instance makes
  its own backups)
- Relates to: 0160 (a backup holds the whole database)

## Context

An install without a container left backups to the operator: `pg_dump` as
the owner, the two folders, then `tableurdb backups record`. Health could
say that no backup service ran, and Administration could neither schedule
one nor ask for one. A team that chose systemd rather than Compose did not
have the same instance.

The stack's service signs in as the application for what they say to each
other, and dumps as `tableurdb_backup` with a password. On the machine,
PostgreSQL knows each account by its name through the socket, and asks no
password: one process, one account, one role.

## Decision

- **A third unit,** `tableurdb-backup.service`, runs `tableurdb backups
serve` as the account `tableurdb_backup`. It is held as the other units
  are. It reads the files and the certificates, bound under the names a
  backup of the stack holds, and it alone writes
  `/var/lib/tableurdb-backups`. That folder is not in the application's:
  whoever holds a folder may move away what stands in it.
- **The dump takes no password** when the address is a local socket: the
  socket already said who asks. Compose still gives
  `BACKUP_DATABASE_PASSWORD`.
- **The same role talks to the instance.** Peer authentication names one
  role: `tableurdb_backup` reads the schedule, writes the service's rows
  and queues the job that says a backup ended. The unit runs
  `database prepare --backup-role`, which gives those rights when the role is
  there. It still reads every table and changes no table of a base. It passes
  the queue's row security as it does to dump it, and no policy names it: a
  dump would carry the policy, and need the role where it is restored.
- **The application and the service share one group, `tableurdb_files`,**
  which holds the files to copy and nothing else. No account joins
  another's group: `tableurdb` reads the settings of the tables' owner,
  which the application must not. The certificates' keys, sealed by
  `AUTH_ENCRYPTION_KEY`, are readable by that group.
- **The application's unit makes the folders of the files and of the
  certificates,** and the service does not start without them: a backup
  that lacks them would say it succeeded.
- **0197 stays the contract of the service:** Administration's schedule,
  the folder `scripts/restore.sh` reads, age, retention. A PostgreSQL of a
  provider has no such service, as `compose.managed.yml` has none.

## Consequences

- An update of a native install makes the third account and starts the
  new unit. The guide says how.
- A backup made by other means is still told with `tableurdb backups
record`.
- The dump role of a Compose stack is given none of those writes, since its
  service signs in as the application: it still changes nothing (0160), with
  a password the application does not hold.

## Rejected

- **Keeping the operator's `pg_dump`.** An install of a team without the
  service is not the install Compose gives.
- **A password for the application role, so the service could sign in as
  it.** The socket already says who asks (0239).
- **An identity map in PostgreSQL,** so one account could sign in as two
  roles. The operator would edit `pg_hba.conf` on every machine.
