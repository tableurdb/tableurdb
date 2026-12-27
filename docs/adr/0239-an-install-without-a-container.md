# 0239 — An install without a container

- Status: Accepted (amends 0019: the image is no longer the only way to run it); amended by 0251
- Date: 2026-12-25
- Relates to: 0003 (PostgreSQL, and the application's own role), 0048 (what
  a release carries), 0099 (an automation's script in its own process), 0197
  (backups made by a service the application cannot reach)

## Context

TableurDB was installed one way: the release's Compose files and its image.
Some machines take no container engine: a policy that allows none, a small
virtual machine that already runs PostgreSQL, a host kept by people who
know systemd and packages and nothing of images. For them the product was
out of reach, though nothing in it needs a container: the server is one
Node.js bundle, PostgreSQL is any PostgreSQL, the certificates, the files
and the instance's commands are the process's own.

What the image gives beyond that is what an install by hand usually loses:
a process that holds no privilege and writes nowhere but in its volumes, an
application that does not own its tables (0003), settings read from one
file, one command for the operator.

## Decision

A Linux machine with systemd runs TableurDB as a service, built from a
release's sources, and the guide says how (`docs/operations.md`, "Without a
container"). It is a way to install the same product, not another product:
the same bundle, settings, commands and migrations.

- **Built where it runs** (`scripts/build-native.sh`): the lockfile's
  packages, the server and the web application, then the packages the
  server runs with alone. It refuses a Node.js older than the one the
  repository asks for, before anything is installed. An update is the same
  build on the next release's sources.
- **Two system accounts, two roles, no password.** `tableurdb` owns the
  tables; `tableurdb_app` runs the application and owns none. PostgreSQL on
  the machine knows each by its name through its socket (peer
  authentication), so neither settings file holds a database password. A
  PostgreSQL elsewhere is named in the same two files, over verified TLS.
- **Two units.** `tableurdb-prepare.service` runs the migrations as the
  owner before each start, with `/etc/tableurdb/owner.env`, which the
  application's account cannot read; `tableurdb.service` requires it and
  runs the server as `tableurdb_app`, with `/etc/tableurdb/env`. A refused
  upgrade stops the first and the second does not start, as `prepare` stops
  `app` in the stack.
- **Held as the image is.** Both units ask for no capability, no new
  privilege, the system's files read-only, no home, a `/tmp` of their own,
  a filter on system calls, and the network's address families alone. The
  server writes in `/var/lib/tableurdb` (files, certificates) and
  `/var/cache/tableurdb` (what is on its way: an import, an export), which
  systemd makes and gives to its account.
- **One command**, `tableurdb`, as in the stack: it reads the settings of
  the account that runs it (`sudo -u tableurdb_app tableurdb install-token`,
  `sudo -u tableurdb tableurdb database indexes`) and refuses anyone else.
- **Backups are the operator's**: `pg_dump` as the owner, the two folders,
  then `tableurdb backups record`, so that Health shows the run and the
  alert of a late backup holds. The guide gives the commands and the
  restore.

The install is tried as an operator makes it (`scripts/smoke-native.sh`):
the guide's own blocks of commands are read from the guide and played, on
a machine with systemd, in CI on every change. It then reads what the
process holds, writes where it may and where it may not, makes the first
account, a table, rows and an image, updates, backs up and restores. A
command changed in the guide is a command tried.

## Rejected

- **One account for both.** The application would sign in as the role that
  owns its tables: a stolen session of the process could then drop the
  change trail's protections (0003), and Health warns of it.
- **A password for a PostgreSQL on the same machine.** The socket already
  says who asks; a secret written in a file adds something to steal and
  to rotate.
- **An archive of the built product as a release's file.** Some of the
  packages carry code built for a processor and a C library (images,
  password hashes): one archive for each pair, attested and scanned as the
  image is, for what a build of a few minutes gives on the machine itself.
  The sources of a release are already signed by its tag.
- **A script that makes the accounts and the database as root.** They are
  six lines an operator reads in the guide and adapts (another PostgreSQL,
  accounts made by their own tooling); a script would hide them and would
  have to guess.
- **Packages (`.deb`, `.rpm`).** A repository to sign and keep for each
  distribution, before anyone asked.

## Not now

- **Backups from the screen** ("Back up now", a schedule, 0197): they are a
  service of the stack, which holds the owner's role and the folders apart
  from the application. A third unit could do it; until someone asks, the
  operator's own schedule (a timer, `cron`) does, and Health says that no
  backup service runs beside the instance.
- **An address to listen on.** The server answers on every address of the
  machine, on its port; a firewall or the reverse proxy keeps it to those
  who should reach it, as the guide says.
- **The bundled object store and the mail catcher** of the stack: files go
  to the folder, or to an S3 store the operator names.
- **Other service managers**, and systems other than Linux.

## Consequences

- A second way to install is a second thing that can break: a package that
  needs a system library, a write outside the two folders, a system call
  the filter refuses. CI's `native` job installs on every pull request, on
  a machine where the protections hold (a container that runs systemd
  switches most of them off, so the local bench proves less than CI here).
- The build runs the build's tools as root, from the frozen lockfile, as
  the image's build does; what runs afterwards holds nothing.
- An update stops the service for the time of a build. An operator who
  cannot afford it builds in a second checkout and names it to the units.
- Node.js and PostgreSQL are the machine's: the operator updates them, and
  the guide names the versions asked for.
