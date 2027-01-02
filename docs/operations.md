# Operating TableurDB

How to install and run an instance: with Compose, with Podman, or as a
systemd service on Linux with no container engine. People use TableurDB in
a browser, on any system. Procedures were tried on a stack of their own
before they were written down. The Compose commands assume Docker Engine,
Compose, TLS, and a collector of your own are known. The other two ways
are [With Podman](#with-podman) and [Without a container](#without-a-container).

| Task                                     | Section                                                                                   |
| ---------------------------------------- | ----------------------------------------------------------------------------------------- |
| Try TableurDB on your own machine        | [Try it first](#try-it-first)                                                             |
| Install a release                        | [Install](#install)                                                                       |
| Run it without Docker                    | [With Podman](#with-podman)                                                               |
| Run it without a container               | [Without a container](#without-a-container)                                               |
| Choose the machine                       | [What machine](#what-machine)                                                             |
| Change the encryption key                | [Changing the encryption key](#changing-the-encryption-key)                               |
| Keep files in an S3 store, or move them  | [Where files are kept](#where-files-are-kept)                                             |
| Sign people in with your provider        | [Single sign-on, step by step](#single-sign-on-step-by-step)                              |
| Set `PUBLIC_URL` / TLS                   | [Address people open](#address-people-open-public_url)                                    |
| Run behind a reverse proxy               | [Behind a reverse proxy](#behind-a-reverse-proxy)                                         |
| Leave the network through a proxy        | [Out through a proxy](#out-through-a-proxy)                                               |
| Get back in as an administrator          | [When no administrator can sign in](#when-no-administrator-can-sign-in)                   |
| Upgrade TableurDB                        | [Update TableurDB](#update-tableurdb)                                                     |
| Back up and restore                      | [Backups](#backups)                                                                       |
| Use a managed PostgreSQL                 | [A PostgreSQL of your own](#a-postgresql-of-your-own)                                     |
| Provision accounts (SCIM)                | [Provisioning with SCIM](#provisioning-with-scim)                                         |
| Script Administration                    | [The administration API](#the-administration-api)                                         |
| Run several API processes                | [Several API processes](#several-api-processes)                                           |
| See and set the limits                   | [Limits and usage](#limits-and-usage)                                                     |
| Size memory for large reads              | [How much a read may hold](#how-much-a-read-may-hold)                                     |
| Ship logs / metrics                      | [Shipping logs](#shipping-logs-to-a-collector), [Metrics and traces](#metrics-and-traces) |
| Send sign-in events to a collector       | [Sign-in events to a collector](#sign-in-events-to-a-collector)                           |
| Notify when something fails              | [Notifications](integrations/notifications.md)                                            |
| Tell a program what changes in a table   | [Webhooks](integrations/webhooks.md)                                                      |
| Ping a monitor when a job runs           | [Heartbeats](integrations/heartbeats.md)                                                  |
| Post into a room or Alertmanager         | [Rooms and alerts](integrations/rooms.md)                                                 |
| Scrape Prometheus                        | [Metrics](integrations/metrics.md)                                                        |
| Send errors and traces                   | [Errors and traces](integrations/errors.md)                                               |
| See whether the instance can serve       | [Health](integrations/health.md)                                                          |
| Let an application ask people for access | [Applications (OAuth)](integrations/oauth.md)                                             |
| Acceptance checklist                     | [Acceptance checklist](#acceptance-checklist)                                             |

## Try it first

One command, with Compose (2.26+). Docker Engine is the usual engine;
[Podman](#with-podman) runs the same command:

```sh
curl -fsSL https://github.com/tableurdb/tableurdb/releases/latest/download/tableurdb-demo.yml |
  docker compose -f - run --rm -T demo
```

It starts the release's image, a PostgreSQL of its own and a mail catcher,
fills them with made-up bases that show its features in use, and says how
to sign in: as the bases' owner, as someone who writes, comments, or adds
rows, as someone who approves them, or as someone a rule hides fields and
rows from. Run again, it says the same.

- It answers on this machine alone, at `https://localhost:3000`.
  `TABLEURDB_DEMO_PORT=3443`, given to `docker compose`, chooses another
  port. The browser warns of the certificate, which the demo made itself.
- Mail the instance sends is caught on this machine alone, at
  `http://127.0.0.1:8025`. `TABLEURDB_DEMO_MAIL_PORT=8027` chooses another
  port. A sign-up, a reset and an invitation can be tried from there.
- Its secrets are made at random on its first start, on a volume of its own.
- To see Administration, which asks for a second factor:
  `docker compose -p tableurdb-demo exec app tableurdb admin recover --email demo@example.org`
  prints a link that sets a new password for that account, then an administrator.
- To remove all of it: `docker compose -p tableurdb-demo down --volumes`.
- To check the file before you run it, download it, then
  `gh attestation verify tableurdb-demo.yml --repo tableurdb/tableurdb`, as for
  [the archive](#install).

It is not an installation: nothing is backed up, and its secrets lie beside
what they protect. Install for anything you mean to keep.

## Install

Needs Compose (2.26+) with Docker Engine or [Podman](#with-podman),
`curl`, `openssl`, and the port 3000 free. A Linux machine with no
container engine uses [Without a container](#without-a-container) instead.
Each release, from 0.26.0 on, carries what an install is made of,
`tableurdb.tar.gz`: the Compose files, which run that release's image by its
digest, and the scripts (ADR 0201).

```sh
curl -fsSL https://github.com/tableurdb/tableurdb/releases/latest/download/tableurdb.tar.gz | tar -xz
cd tableurdb/docker
install -m 600 .env.example .env
```

Fill in five lines of `.env`:

| Line                           | What                                                                                                                                                                                                                  |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POSTGRES_USER`, `POSTGRES_DB` | Names such as `tableurdb`. The user holds no `/`, `?`, `#` or `:`, and is not `postgres`, `tableurdb_app` or `tableurdb_backup`; the database holds no `?` or `#`. The start refuses these before it creates anything |
| `POSTGRES_PASSWORD`            | `openssl rand -hex 24` makes one. Any character goes; between single quotes when it holds a `$` or a space                                                                                                            |
| `AUTH_ENCRYPTION_KEY`          | `openssl rand -base64 32` makes one. It seals what the instance keeps secret: keep a copy elsewhere, since no backup holds it                                                                                         |
| `PUBLIC_URL`                   | The address people will open, `https://grid.example.org:3000` ([which one](#address-people-open-public_url)). `https://localhost:3000` when empty                                                                     |

Then start it, and ask for the token that makes the first account:

```sh
docker compose up -d
docker compose exec app tableurdb install-token
```

Open `PUBLIC_URL` and give the token with your name and password: you are
the instance's administrator. The token works once, for an hour; the same
command gives another until the account is made (ADR 0080). Until you
[give a certificate](#your-own-certificate), the browser warns of the
instance's own.

Wrong password on volumes that hold nothing yet: `docker compose down -v`,
correct `.env`, start again.

In this guide, `docker compose` is run in `tableurdb/docker`, and
`scripts/…` in `tableurdb`.

**A version of your choice**, rather than the latest: the same file under
`releases/download/vX.Y.Z/`. Never `main` (ADR 0048).

**To check the archive first**, with the GitHub CLI (2.49 or later) signed
in (`gh auth login`, any account: the attestations of a public repository
are read with a token). It answers for the image too, which the archive
names by its digest, for both architectures:

```sh
curl -fsSLO https://github.com/tableurdb/tableurdb/releases/latest/download/tableurdb.tar.gz
gh attestation verify tableurdb.tar.gz --repo tableurdb/tableurdb
```

**More than `compose.yml`.** Name every file of your stack once, in `.env`,
in order: each `docker compose` run in this folder reads it there, and so do
the scripts.

```sh
COMPOSE_FILE=compose.yml:compose.proxy.yml
```

| File                     | What it adds                                                                     |
| ------------------------ | -------------------------------------------------------------------------------- |
| `compose.proxy.yml`      | The port on this machine alone, for a [reverse proxy](#behind-a-reverse-proxy)   |
| `compose.tls.yml`        | [Your own certificate](#your-own-certificate)                                    |
| `compose.ca.yml`         | [Authorities of your own](#authorities-of-your-own), for servers it calls        |
| `compose.extensions.yml` | [Extensions of your own](#extensions-of-your-own), which a dashboard draws       |
| `compose.s3.yml`         | An object store for the [files](#where-files-are-kept)                           |
| `compose.secrets.yml`    | The [secrets in files](#secrets-from-files), through `scripts/compose.sh`        |
| `compose.managed.yml`    | In place of `compose.yml`: [a PostgreSQL of your own](#a-postgresql-of-your-own) |
| A file of your own       | What you change: an update replaces the files above, and leaves yours            |

0.32.0 is the first version of TableurDB, and the earliest this guide
installs.

SPDX SBOMs ship per arch on the release
(`tableurdb-amd64.spdx.json`, `tableurdb-arm64.spdx.json`), and
`image-pin.env` holds the image's name and digest alone.

From the sources instead:

```sh
git clone https://github.com/tableurdb/tableurdb.git && cd tableurdb
git checkout "$(git tag --list 'v*' --sort=-v:refname | head -n 1)"
scripts/build-image.sh
cd docker && install -m 600 .env.example .env   # filled in as above
docker compose up -d
```

HTTPS only on `PUBLIC_URL` (ADR 0029), but for a declared proxy on the same
machine ([Behind a reverse proxy](#behind-a-reverse-proxy)). Without your cert, the instance
makes its own authority; fingerprint in the start log and Administration >
Instance > Health. TLS 1.2 or 1.3; over 1.2, AES-GCM and ChaCha20-Poly1305 with an
ECDHE exchange only, never CBC, for browsers and a proxy in front alike.
HSTS comes with your certificate only: with the instance's authority, it
would leave a browser that does not trust it yet no way past its warning.
`AUTH_ENCRYPTION_KEY` seals source passwords, second factors, and
TLS keys — lose it and they stay closed. Leave disk room beside the volumes
for the largest upload/import/export/snapshot, written there whole on its way.

A modified build that publishes its own source gives its address in
`apps/web/lib/source-address.ts` before the build (shown in About, and where
a screen names a guide).

### With Podman

On a machine without Docker, such as RHEL and what is built from it: Podman
5.4 or later, run by an ordinary user, SELinux left on. `docker` is then
Podman under that name, which hands `docker compose` to Docker's Compose.
On RHEL and its like:

```sh
sudo dnf install podman podman-docker dnf-plugins-core
sudo dnf config-manager --add-repo https://download.docker.com/linux/rhel/docker-ce.repo
sudo dnf install docker-compose-plugin
```

On Debian 13: `sudo apt install podman podman-docker docker-compose`. On
Ubuntu 26.04: `sudo apt install podman podman-docker docker-compose-v2`, and
one line more. Its AppArmor profile of `pasta`, Podman's network, refuses the
signal that ends it ([bug 2154379](https://bugs.launchpad.net/ubuntu/+source/passt/+bug/2154379)):
without that line the last container to stop fails to, and a restore with it.

```sh
sudo sed -i '/include <abstractions\/pasta>/a\  signal (receive) set=(term) peer=podman,' /etc/apparmor.d/usr.bin.pasta
sudo apparmor_parser -r /etc/apparmor.d/usr.bin.pasta
```

Then, as the user who will run TableurDB:

```sh
systemctl --user enable --now podman.socket podman-restart.service
sudo loginctl enable-linger "$USER"   # it runs with nobody signed in
sudo touch /etc/containers/nodocker   # no reminder at each command
docker compose version                # must say Docker Compose, 2.26 or later
```

`podman-compose` is another program, which reads these files otherwise: the
instance did not start with it (1.3.0).

The rest of this guide holds, its commands and scripts as they are written,
but for this:

- **Clients' addresses.** Podman forwards the port itself, so every visitor
  has one address, the container's, in the sign-in events and in the rate
  limits they then share. Put a [reverse proxy](#behind-a-reverse-proxy) on
  the same machine, with `compose.proxy.yml`, and declare the network's range
  (`docker network inspect tableurdb_internal`). Never declare it while the
  port is open to others: they come from that range too, and could claim any
  address. Or, from Podman 6.0 on, with no container running, an option
  it calls experimental: `rootless_port_forwarder = "pasta"`, under
  `[network]` in `~/.config/containers/containers.conf`.
- **After a restart of the machine**, before Podman 5.8.2, its service starts
  none of these containers. Once:

  ```sh
  mkdir -p ~/.config/systemd/user/podman-restart.service.d
  cat > ~/.config/systemd/user/podman-restart.service.d/override.conf <<'EOF'
  [Service]
  ExecStart=
  ExecStart=/usr/bin/podman start --all --filter restart-policy=always --filter restart-policy=unless-stopped
  EOF
  systemctl --user daemon-reload
  ```

- **A file or a folder for the user 1000** (`own-tls`, `BACKUP_SERVICE_DIR`) is
  given with `podman unshare chown -R 1000:1000 <folder>`, not `sudo chown`.
  The Compose files label what they mount for SELinux: give them folders that
  serve nothing else.
- **A port under 1024** (`compose.port.yml`) first asks for
  `net.ipv4.ip_unprivileged_port_start=443` in `/etc/sysctl.d/`.
- **`docker save`** ([Offline](#offline)) takes `--multi-image-archive`. Without
  it, the second image is saved as another name of the first.

### Without a container

On a Linux machine with systemd and no container engine, TableurDB runs as
a service, built from a release's sources (ADR 0239). It needs PostgreSQL
16 or later, on this machine in what follows, Node.js 26 or later in
`/usr/local/bin` or `/usr/bin`, where the units look for it in that order,
pnpm (`npm install --global pnpm`), `git`, `openssl`, and the port 4000
free. Node.js's own build also asks for `libatomic1` on Debian and Ubuntu,
`libatomic` on Fedora, Red Hat and what is built from it.

Three accounts with no shell, which PostgreSQL knows by their names through
its socket and asks no password: `tableurdb` owns the tables and runs the
migrations, `tableurdb_app` runs the application and owns none
([The application's database role](#the-applications-database-role)),
`tableurdb_backup` makes the backups and reads everything, as the stack's
dump role does. The application and the backup service share one group,
`tableurdb_files`, for the files the service copies; none reads another's
settings. As root:

```sh
groupadd --system tableurdb_files
useradd --system --no-create-home --shell /usr/sbin/nologin tableurdb
useradd --system --no-create-home --shell /usr/sbin/nologin tableurdb_app
useradd --system --no-create-home --shell /usr/sbin/nologin tableurdb_backup
runuser -u postgres -- createuser tableurdb
runuser -u postgres -- createuser tableurdb_app
runuser -u postgres -- createuser tableurdb_backup
runuser -u postgres -- createdb --owner tableurdb tableurdb
runuser -u postgres -- psql -c 'GRANT tableurdb_app TO tableurdb WITH INHERIT FALSE, SET TRUE'
runuser -u postgres -- psql -c 'ALTER ROLE tableurdb_backup LOGIN INHERIT BYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION'
runuser -u postgres -- psql -d tableurdb -c 'GRANT pg_read_all_data TO tableurdb_backup'
```

Then the release, built where it will run, its settings, the command and
the units. `pg_dump` of this machine must be of a version the server
accepts (the PostgreSQL packages install it). The build takes some 1.5 GiB of
free memory: on a smaller machine, add a swap file for its time.

```sh
(
  set -e
  umask 022
  git clone https://github.com/tableurdb/tableurdb.git /opt/tableurdb
  cd /opt/tableurdb
  git checkout "$(git tag --list 'v*' --sort=-v:refname | head -n 1)"
  scripts/build-native.sh
  install -d /etc/tableurdb
  install -m 640 -g tableurdb_app systemd/env.example /etc/tableurdb/env
  install -m 640 -g tableurdb systemd/owner.env.example /etc/tableurdb/owner.env
  install -m 640 -g tableurdb_backup systemd/backup.env.example /etc/tableurdb/backup.env
  install -m 755 systemd/tableurdb /usr/local/bin/tableurdb
  install -m 644 systemd/tableurdb.service systemd/tableurdb-prepare.service systemd/tableurdb-backup.service /etc/systemd/system/
)
```

It ends at the first command that fails: what follows was not done.

In `/etc/tableurdb/env`, give `AUTH_ENCRYPTION_KEY` (`openssl rand -base64
32`; keep a copy elsewhere) and `PUBLIC_URL`, the address people will open,
`https://grid.example.org:4000`. Then start it, and ask for the token that
makes the first account:

```sh
systemctl daemon-reload
systemctl enable --now tableurdb tableurdb-backup
runuser -u tableurdb_app -- /usr/local/bin/tableurdb install-token
```

Each start makes the database ready first (`tableurdb-prepare.service`, as the
tables' owner, with `/etc/tableurdb/owner.env`, which the application cannot
read). It waits up to five minutes for a PostgreSQL that does not answer yet,
one that recovers or whose machine starts later, and never repeats a migration
that was refused. Then it starts the application, which holds no privilege,
writes in `/var/lib/tableurdb` and `/var/cache/tableurdb` alone, and listens
above 1024: a [reverse proxy](#behind-a-reverse-proxy) on the machine answers
on 443. The backup service starts beside it (`tableurdb-backup.service`),
reads `/etc/tableurdb/backup.env`, and writes `/var/lib/tableurdb-backups`
alone. What you change in a unit goes in a drop-in (`systemctl edit
tableurdb`), which an update leaves.

The rest of this guide is written for Compose. Here:

| In this guide                                 | Without a container                                                 |
| --------------------------------------------- | ------------------------------------------------------------------- |
| `docker/.env`                                 | `/etc/tableurdb/env`, under the same names                          |
| `docker compose up -d`, `docker compose stop` | `systemctl start tableurdb`, `systemctl stop tableurdb`             |
| `docker compose exec app tableurdb …`         | `runuser -u tableurdb_app -- /usr/local/bin/tableurdb …`            |
| `docker compose logs app`, `… logs prepare`   | `journalctl -u tableurdb`, `-u tableurdb-prepare`                   |
| `docker compose logs backup`                  | `journalctl -u tableurdb-backup`                                    |
| The volumes `files_data` and `tls_data`       | `/var/lib/tableurdb/files` and `/var/lib/tableurdb/tls`             |
| The volume `backups_data`                     | `/var/lib/tableurdb-backups`                                        |
| `BACKUP_SERVICE_DIR`                          | A drop-in of `tableurdb-backup` that binds another disk             |
| A file of the stack (`own-tls/`, `own-ca/`)   | A file `tableurdb_app` reads, named in the settings                 |
| `NODE_EXTRA_CA_CERTS` in `.env`               | In a drop-in ([Authorities of your own](#authorities-of-your-own))  |
| The folder `extensions` of the stack          | A folder `tableurdb_app` reads, named by `EXTENSIONS_DIR`           |
| `TABLEURDB_ACCEPT_UPGRADE` in `.env`          | In `/etc/tableurdb/owner.env`                                       |
| `docker compose run --rm indexes`             | `runuser -u tableurdb -- /usr/local/bin/tableurdb database indexes` |

**To update**, back up first, then, the services stopped while the new
version is built:

```sh
(
  set -e
  umask 022
  cd /opt/tableurdb
  git fetch --tags
  git checkout "$(git tag --list 'v*' --sort=-v:refname | head -n 1)"
  systemctl stop tableurdb-backup tableurdb
  scripts/build-native.sh
  install -m 755 systemd/tableurdb /usr/local/bin/tableurdb
  install -m 644 systemd/tableurdb.service systemd/tableurdb-prepare.service systemd/tableurdb-backup.service /etc/systemd/system/
  systemctl daemon-reload
  runuser -u tableurdb_app -- /usr/local/bin/tableurdb settings check
  systemctl start tableurdb tableurdb-backup
)
```

It ends at the first command that fails, a build that lacked memory for one,
and leaves the services stopped, the database as it was: put right what it
says, then play it again. The check names the line of the settings the new
version refuses, before anything has changed. An upgrade that stops says why in `journalctl -u
tableurdb-prepare` ([when an upgrade stops](#from-the-sources-and-when-an-upgrade-stops)).
To go back, play the same commands with the tag of the version before. When
the journal says that migrations were kept, that version no longer opens the
database: in place of the line that starts the services, restore the backup
taken before the update, as below. A version before 0.44.0 has no
`restore-native.sh`: its own `docs/operations.md`, in the checkout, says how.

An install made before it had a backup service lacks what this one runs
under. Once, after the checkout and before the services start: the lines of the
first block above that name `tableurdb_files` or `tableurdb_backup`, the one
of the second that installs `/etc/tableurdb/backup.env`, then
`chmod -R g+rX /var/lib/tableurdb`, for the group to read what is kept
already. `systemctl enable tableurdb-backup` starts it with the machine.

**Backups** are the instance's own, as with Compose ([Backups](#backups)):
Administration sets the schedule, "Back up now", the days kept and an age
key. They go to `/var/lib/tableurdb-backups`, on the same disk as the
rest. Another disk, in a drop-in (`systemctl edit tableurdb-backup`):

```
[Service]
BindPaths=/mnt/backups:/var/lib/tableurdb-backups
```

That folder is the service's: `install -d -o tableurdb_backup -g
tableurdb_backup -m 700 /mnt/backups`. The service alone sees it under the
other name: in what follows, `/mnt/backups` takes the place of
`/var/lib/tableurdb-backups`.

A PostgreSQL of a provider has no such service: its own means keep the
database, and the files are copied apart. `tableurdb backups record`
still tells the instance of a backup made by other means.

`AUTH_ENCRYPTION_KEY` is in no backup: keep `/etc/tableurdb/env` apart.
To ask for one now, and to restore a folder the service made, on this
machine or another installed as above:

```sh
# Administration → Instance → Health, "Back up now", or wait for the hour set there.
ls /var/lib/tableurdb-backups
```

```sh
/opt/tableurdb/scripts/restore-native.sh /var/lib/tableurdb-backups/tableurdb-YYYYMMDDTHHMMSSZ
```

The instance serves while the backup is restored beside what it holds, brought
to this version, and the key in place tried on it: there must be room for both,
and a backup that cannot be restored whole, or that another key sealed, changes
nothing. Then the services stop, the new data takes the place of the old, and
they start. What ends a restore, what it leaves and how the next run settles it
are as [with Compose](#backups), exit codes included, with
`journalctl -u tableurdb` in place of `docker compose logs`.
`RESTORE_START_SECONDS` default 120. What others added to the database comes
back as [with Compose](#what-others-add-to-the-database), and belongs to
`tableurdb`.

On a new machine, install as above, with the key you kept in
`/etc/tableurdb/env`, then restore: nothing needs to be started first.
`systemctl enable tableurdb tableurdb-backup` starts both with the machine.

An encrypted backup is first opened with `age --decrypt --identity`, each
`.age` file to the name without that ending, beside it: `SHA256SUMS` names the
sealed ones.

### What machine

Measured with the release's composition, the application and PostgreSQL
held to the limits below, on a table of 100,000 generated rows that ten
people and two integrations read, sort, search and write at once. What a
row gives depends on the processor's core: the figures were taken on a
recent laptop's, and the first row's again for eight hours on a slower
one, a low-power laptop processor of 2021, each of its sorts by a view
sorted the same way:

| Application + PostgreSQL                           | What it gives                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2 CPU, 1.5 GiB (1 CPU, 1 GiB + 1 CPU, 512 MiB)     | 95% of calls under 0.3 s, 99% of sorts and searches under 1.7 s, none failed in 30 minutes. The application peaked at 360 MiB, PostgreSQL at 280 MiB. On the slower core, for eight hours while the table grew to some 149,000 rows: 95% of calls under 0.6 s (0.4 s the first hour, 0.8 s the last), 99% of sorts under 1.1 s and of searches under 2.2 s, none failed; PostgreSQL used 80 to 90% of its CPU, and each process peaked at 360 MiB |
| 1 CPU, 1 GiB (0.6 CPU, 640 MiB + 0.4 CPU, 384 MiB) | Holds, slowly: 95% of calls under 3 to 12 s, by the minute. A sort of the 100,000 rows may pass a read's time and answer `read_timeout` (503): 6% of sorts did, in 15 minutes                                                                                                                                                                                                                                                                     |
| 512 MiB (320 + 192 MiB)                            | Too small: PostgreSQL's defaults do not fit in 192 MiB                                                                                                                                                                                                                                                                                                                                                                                            |

The first is the smallest machine for daily work; the second, for a
trial. On the faster core the sorts were asked without a view. A view
sorted by a field reads its pages by an index of that field (ADR 0195),
and so does any read sorted the same way: without
those indexes, the slower core's first row answered 95% of sorts only
within 7 s, some not at all (`read_timeout`), and its PostgreSQL needed
a second CPU. A search reads every row it may match: on a slower core
it is the slowest call, and grows with the table. An object store in
the stack, a large import or export, and a client database on the same
machine come on top.

### Secrets from files

Any of `DATABASE_URL`, `DATABASE_PASSWORD`, `AUTH_ENCRYPTION_KEY`,
`AUTH_ENCRYPTION_PREVIOUS_KEYS`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`,
`SMTP_PASSWORD`, `OIDC_CLIENT_SECRET`, `METRICS_TOKEN`,
`OTEL_EXPORTER_OTLP_HEADERS`, `TABLEURDB_OUTBOUND_PROXY` may use `NAME_FILE`
instead of `NAME`. Both set is refused at start. Trailing newline ignored. App
user is 1000.
`DATABASE_PASSWORD` gives the password apart from `DATABASE_URL`, which then
needs none: it may hold any character, where the address would need `/`,
`?`, `#` and `%` percent-encoded.

A file of your own names it and mounts the file, as `compose.secrets.yml` does
for the two below.

Bundled DB secrets out of `.env`:

```sh
scripts/install.sh
scripts/compose.sh up -d
```

`install.sh` writes `secrets/` beside `.env` and mounts via
`compose.secrets.yml`, which it names in `COMPOSE_FILE`. From then on every
`docker compose` command of this guide is `scripts/compose.sh`, with the same
words after it: it gives Compose the secrets. `backup.sh` and
`restore.sh` read them by themselves.

When a process of the stack crashes, it leaves no core file: the Compose files
set that limit to 0. A host that hands crashes to a program of its own may still
note the process's environment (`systemd-coredump` does, in the journal), where
a key given by `.env` is and one given by a file is not.

### Email and single sign-on: Administration, or the environment

SMTP / OIDC / SAML (GitHub: Administration only): Administration → Connections → Mail and sign-on after the first account, or
`.env` (`SMTP_*`, `OIDC_*`, `OIDC_TRUST_ADDRESSES`, `SAML_*`, `SAML_TRUST_ADDRESSES`;
`.env.example` names each). Environment wins; Administration shows it without
secrets and cannot change it (ADR 0083). Half a config is none: every line
of a server is needed, but `SMTP_PORT` (587), and `SMTP_USER` with
`SMTP_PASSWORD` for a relay that asks for no account. A certificate signed by
a private authority: [Authorities of your own](#authorities-of-your-own).
The largest attachment, `ATTACHMENT_MAX_BYTES`, follows the same rule.

A mail nobody waits for at a screen (a mention, a role given, an alert, a
word about an account's safety, an administrator's message) is queued by
what causes it and sent by a worker (ADR 0220): no request waits for the
relay. A relay that does not take it is tried again, ten times in some
three and a half hours, each wait longer than the last; one that refuses
the mail for good (its recipient or its content, a 5xx answer) is not.
`tableurdb_mail_failed_total` counts every try that failed, by what became
of it (`retried`, `refused`, `gave_up`), and the log says `mail refused by
the relay` or `mail given up after its last try`, without the address. A
code, a link to sign up or to choose a password, and an invitation are sent
while the person waits, and the page says when the relay did not take them.

Every mail the instance writes to a person says that a program wrote it
(`Auto-Submitted: auto-generated`, RFC 3834), so a mailbox's out-of-office
rule does not answer it to the sender's address. A mail an automation
sends, a webhook's and a notification channel's do not say so: the address
they go to may be a tool's that reads a mailbox, and one can be set to
leave aside a mail that says it is automatic.

#### Single sign-on, step by step

Administration → Connections → Mail and sign-on shows what the provider asks for before
anything is saved.

**OpenID Connect**

1. At the provider, register a web application (a confidential client, with
   the authorization code flow) and give it the **Redirect URL**. Give it the
   **Back-channel logout URL** if it has a field for one: sessions then end
   here when they end there.
2. Copy its **issuer** exactly as the provider writes it, its last slash
   included, then the client ID and the secret.
3. If your own authority signed the provider's certificate, paste that
   authority under **Certificate**.
4. **Test issuer** says what is wrong: nobody answers, the certificate is not
   verified, no OpenID discovery at that address, or the other name the
   provider goes by.
5. Save, then sign in from a private window. Keep your own session open until
   it has worked.

Keycloak: the issuer is `https://<host>/realms/<realm>`. authentik: it is
`https://<host>/application/o/<slug>/`, and its own `email` mapping says that
no address is verified, so that every first sign-in is refused: give the
provider a mapping that returns `"email_verified": True` if addresses are
verified there.

**SAML**

1. Give the provider the **ACS URL** and the **Entity ID of this instance**
   (its audience). Have it sign the response, the assertion or both, and take
   requests that are not signed.
2. Copy its sign-in address (SSO URL, with the redirect binding) and its
   signing certificate, as PEM or as its metadata writes it.
3. Have it send a persistent NameID: an account is then found by it whatever
   its address becomes.
4. SAML cannot say that an address is verified: read the next paragraph.

**GitHub** (github.com)

1. At GitHub, in the settings of your organization or your account (Developer
   settings → OAuth apps), register an application with the **Authorization
   callback URL** shown here, and make it a client secret.
2. Give the client ID and the secret. To let in only the members of an
   organization, type its name as in its address, `github.com/<name>`.
3. **Check and save GitHub** asks GitHub whether it knows the application and
   the organization, and saves nothing it refuses. The instance must reach
   `github.com` and `api.github.com`.
4. An organization that restricts OAuth apps must approve this one, or none of
   its members is seen as one.

It is set in Administration alone, not by the environment. A person is found by
the number of their GitHub account, and reached the first time by its main
address, which GitHub must say is verified. The organization is asked at each
sign-in: who left it no longer comes in, but a session already open lasts until
it ends, so disable the account here too. If the organization changes its name,
save the new one. Without an organization, anyone with a GitHub account may
sign up as far as **Who may sign up** lets them.

**From the provider's own page of applications**, the **Sign-in address**
opens a sign-in here. A SAML provider that posts its answer by itself works
too: the sign-in is asked for again from here, without a step more for the
person.

A refused sign-in says why on the sign-in page, and in the sign-in trail
(Administration → Trails → Sign-ins).

**Addresses a provider does not prove** (ADR 0164). A first sign-in makes an
account, or reaches the one with the same address, only with a proved
address: an OIDC provider says `email_verified: true`, or **This identity
provider verifies addresses** is on (`OIDC_TRUST_ADDRESSES=true`,
`SAML_TRUST_ADDRESSES=true`), for an OIDC provider that does not say or for
SAML, which cannot. Either variable acts only beside its provider's others in
the environment: alone, beside a provider saved in Administration, it changes
nothing. Locked out by it: the recovery command with `--create` ("When no
administrator can sign in"), then turn it on in Administration. Turn it on only if people cannot change their address at
the provider without proving it. `email_verified: false` is always refused.
An address a sign-up refuses (no full domain, a sign such as `&` or `/`, a
letter outside ASCII) makes no account either (`sso_address_invalid`); it
still finds the account that holds it. Before the provider sends another
address for that person, give it to their account (Administration → People):
a sign-in by address alone would otherwise make a second one. SAML's is read
from `email`, `mail` or the NameID, then, past one a sign-up refuses, from the
`emailaddress` claim.
The second factor here is still required when set. Bound accounts are found
by subject afterwards, whatever their address says.
Transient/address NameIDs bind nothing. Email notifies when an existing
account is bound.

**Bindings before 0.4.0** may be address-only; they survive upgrades. Audit:

```sql
SELECT u.email, i.provider, i.issuer, i.subject, i.created_at, i.last_seen_at
FROM sso_identities i JOIN users u ON u.id = i.user_id
WHERE i.provider = 'saml' AND i.created_at > u.created_at
ORDER BY EXISTS (SELECT 1 FROM attributions a WHERE a.user_id = u.id
  AND a.instance_role = 'administrator') DESC, i.created_at;
```

Unlink in Administration, then end sessions.

**Attributes from the sign-in** (ADR 0234). For a row rule that names a
person's attribute (their ward, their department) without provisioning: add
the attribute in Administration → People → Attributes, choose **A claim at
sign-in**, and give the name the provider sends it under, an ID token's claim
or an assertion's attribute (`department`,
`https://example.org/claims/ward`). Each OIDC or SAML sign-in then sets the
account's values to what the provider says: a text or a list of texts, twenty
values of 200 characters at most. A claim the provider stops sending takes the
value away, and such a rule then gives that person no row. Only a top-level
claim of the ID token is read, never the UserInfo endpoint nor a path into an
object: have the provider send the value under a name of its own. On an
account the provider signs in, the value is no longer set by hand. An
attribute has one source: a claim, or a field of SCIM ("Provisioning with SCIM").

**Second factor.** Whoever holds a role of Administration always keeps an
authenticator app or a passkey of their own, even with
**Trust the identity provider's second factor** (ADR 0163). Others: provider `amr`/`acr`
or SAML auth class can replace the local factor when that setting is on.

**Sessions.** SAML sessions never outlive `SessionNotOnOrAfter`. Disabling at
the IdP does not end sessions or API tokens here — disable/deprovision here,
or OIDC back-channel logout URL under Connections. Sign-out here leaves the
IdP session for other apps.

**SSO-only** offers to end password sessions and revoke non-admin API tokens.
It turns on only while an active admin has a password. Last provider and last
admin with a password cannot be removed while on, by Administration or by
SCIM.

**SAML cert rotation:** paste new PEM beside old, switch, remove old. OIDC
must sign ID tokens with a published key.

### Encryption at rest

`AUTH_ENCRYPTION_KEY` ciphertext stays sealed wherever copied. Rows, trail,
and files are as safe as their storage: put `postgres_18` and files
(`files` volume or bucket) on encrypted storage with a key kept apart.

S3 object encryption optional: `S3_SERVER_SIDE_ENCRYPTION=AES256` or
`aws:kms` (+ `S3_KMS_KEY_ID`). Service must accept it or uploads fail.

### Changing the encryption key

1. `docker compose exec app tableurdb keys new` → `20261113:Jm0…=`
2. Move old key to `AUTH_ENCRYPTION_PREVIOUS_KEYS` (prefix `0:` if it had no
   id); put new key in `AUTH_ENCRYPTION_KEY`.
3. `docker compose up -d`
4. `docker compose exec app tableurdb keys rotate` then `keys status`
5. When status shows only the new key, drop the old from
   `AUTH_ENCRYPTION_PREVIOUS_KEYS` but keep it with backups made under it.
   If the change trail goes to a collector, its batches already sent keep
   the key that signed them (status counts them): keep the old key there
   as long as `tableurdb trail verify` must check them.

Backup codes are hashes: before removing the previous key, tell people to
make theirs again (Account, "Second factor", "Make new backup codes").

### Uploads

Written to system temp, then to the files store — never whole in memory.
`UPLOAD_CONCURRENCY` 1–64 (default 8); over → 503 + `Retry-After`. One
account or one public form holds a quarter of them (two at least), and public
forms together half: accounts keep the rest, whoever has a form's link. Files
read for an import: two at once per API process, each in a process of its own (512 MiB of
heap, ADR 0203); a preview past that → 503 `imports_busy`, an import waits
(ADR 0183). Public
forms: 30 files/min/address; unclaimed after a day purged hourly (ADR 0062).

A file being sent takes the time it needs, whatever its size and the line
it comes over: it is cut only when nothing of it has come for 15 s, or less
than 64 KiB in a minute. One that passes its limit is refused there and then.
Any other request is received whole within five minutes
(`timeout.request_received_ms`).

### Where files are kept

Default: `files` volume. S3: `compose.s3.yml`, a store in the stack (needs
`RUSTFS_ACCESS_KEY` / `RUSTFS_SECRET_KEY`), or one of your own with
`STORAGE_DRIVER=s3` + `S3_*`.

An instance that holds files already copies them before it switches, and
once more after, for what was written meanwhile. To the store in the stack,
its two keys in `.env` and `compose.s3.yml` named in `COMPOSE_FILE`:

```bash
docker compose run --rm app tableurdb storage migrate --from disk --to s3
docker compose up -d
docker compose exec app tableurdb storage migrate --from disk --to s3
```

One of your own answers over HTTPS; when a private authority signed its
certificate, name it in `S3_CA_FILE`
([Authorities of your own](#authorities-of-your-own)). Its key needs to
list, read, write and delete in the bucket, and to create it unless you
did. `S3_REGION` is the one the store is set to (`us-east-1` when left
empty; Garage names its own). The bucket belongs to this instance alone.

On a machine whose role opens the bucket (an instance, a task or a pod of
AWS), no key needs to be kept: leave `S3_ACCESS_KEY` and `S3_SECRET_KEY`
empty and set `S3_CREDENTIALS=machine`. The instance asks the machine for
short-lived keys, and for new ones before they end. In a container of a
virtual machine, that machine's metadata service must answer containers too:
on EC2, a hop limit of 2 (`HttpPutResponseHopLimit`). Every container of the
machine can then ask for the role: give it this bucket and nothing else. A pod's or a task's own settings (`AWS_ROLE_ARN`,
`AWS_WEB_IDENTITY_TOKEN_FILE`, `AWS_CONTAINER_CREDENTIALS_FULL_URI`), which
the platform sets, are read as they are.

Set `S3_*` and write `STORAGE_DRIVER=disk`, without which a store set whole
is read at once, files still to be copied or not. Then:

```bash
docker compose up -d
docker compose exec app tableurdb storage migrate --from disk --to s3
# STORAGE_DRIVER=s3, up -d, then the same command again
```

One store per instance: **a copy of an instance, made to try an upgrade for
example, takes a bucket or a folder of its own.** What is deleted for good on
the copy, by someone or at its date, is deleted from the store they share.
Restore a database with the files of the same moment.

Files that no row names any more (an upload given up, a file taken out of
its cell) are deleted each night, once the instance's database has been alone
on the store for seven days. A copy on the same store, or a database brought
back without its files, names fewer files than there are: while another
database has used the store in the last two days, nothing is deleted and
Health says so. The seven days start again after it, after a move to another
store, and at the first start of the version that brought this.
`tableurdb storage sweep [--dry-run]` does the same at once, and says until
when it waits; `--force` does not wait, when no other instance uses the store.

A transfer with an S3 store takes as long as it needs: a large file read
over a slow link, or copied by `storage migrate`, streams to its end. What
is bounded is how long the store keeps it waiting: 60 s for its answer,
and 60 s for its next bytes either way (`timeout.object_store_ms`). A file it
copies by itself, for a table's copy, has a second more for each MiB
(`timeout.object_store_copy_mib_ms`).

A store that does not serve (down, unreachable, silent past that minute,
answering that it failed, refusing the instance for its keys, its region or
its bucket, showing a certificate not trusted, or left unasked for want of
the machine's role) loses nothing, and rows are still written. An
upload or a file's read answers `503 storage_unavailable` with
`Retry-After`, never as a file that is gone, and
`tableurdb_storage_unavailable_total` counts such calls. Health's storage
check waits 10 s for the store (`timeout.object_store_connect_ms`), then
says what it or the network answered (`s3: ENOTFOUND`, `s3: AccessDenied`)
and what to look at. Once the store is back, everything it held is read
again.

### When the key does not open the certificates

Authority keys on `tls` are sealed with `AUTH_ENCRYPTION_KEY`. Wrong key →
`certs` or managed `app` exits. Put the sealing key back (or in
`AUTH_ENCRYPTION_PREVIOUS_KEYS`). If lost for good:

```bash
docker compose down
docker compose run --rm certs tableurdb tls reset --yes
docker compose up -d
# managed: run --rm app tableurdb tls reset --yes
```

Workstations and client DBs that trusted the old authority must take the
new one. What the lost key sealed in the database stays closed, and is given
again; `docker compose exec app tableurdb keys status` names each:

- Second factors: an administrator's first, by
  [`admin recover --clear-factors`](#when-no-administrator-can-sign-in),
  then the others' in Administration → People → Accounts. Backup codes are void too.
- The passwords of client databases, mail and single sign-on, the secrets of
  channels, webhooks and automations: typed again where each is set.

### Your own certificate

```sh
mkdir own-tls   # in tableurdb/docker
cp fullchain.pem own-tls/cert.pem   # the certificate, then its intermediates
cp privkey.pem own-tls/key.pem
sudo chown -R 1000 own-tls && sudo chmod 600 own-tls/key.pem
# .env
COMPOSE_FILE=compose.yml:compose.tls.yml
```

Then `docker compose up -d`. The certificate names the host of
`PUBLIC_URL`; a private root may be left out. To renew it, replace both
files: they are read again within a minute. A pair that does not match is
refused (`TLS certificate check failed` in the log, with the reason), and
the one before stays. The health check trusts the certificate the process
serves: a file replaced under it does not make the container unhealthy.

A container that is not healthy says why (a certificate lapsed, or for
another name than `PUBLIC_URL`'s):

```sh
docker inspect -f '{{range .State.Health.Log}}{{.Output}}{{end}}' \
  "$(docker compose ps -q app)"
```

### Authorities of your own

For a mail relay, an identity provider, a syslog collector or an object
store whose certificate a private authority signed. In Administration →
Connections → Mail and sign-on, paste that authority beside the server. When `.env` names the
server, as it always does the object store, mount the authority's file:

```sh
mkdir -p own-ca && cp company-ca.pem own-ca/company.pem   # in tableurdb/docker
chmod 644 own-ca/company.pem
# .env
COMPOSE_FILE=compose.yml:compose.ca.yml
SMTP_CA_FILE=/own-ca/company.pem     # or OIDC_CA_FILE, SYSLOG_CA_FILE, S3_CA_FILE
```

Each is trusted for its server alone, beside the system's. A file that
cannot be read, or one named without its server, stops the start and says so.

A notification channel or a heartbeat has no such setting:
`NODE_EXTRA_CA_CERTS=/own-ca/company.pem` trusts the authority for every call
the instance makes. Without a container, that line does nothing in
`/etc/tableurdb/env`, which Node.js opens too late for it: the check of the
settings and the start say so. Give it to the service, in a drop-in
(`systemctl edit tableurdb`), then restart it:

```
[Service]
Environment=NODE_EXTRA_CA_CERTS=/etc/tableurdb/company.pem
```

### Extensions of your own

A dashboard can draw a page of your own, in a closed frame, given the rows
of a view as its reader may read them
([`docs/integrations/extensions.md`](integrations/extensions.md), ADR 0240).
Each is a folder you put on the machine:

```sh
mkdir -p extensions && cp -R row-cards extensions/   # in tableurdb/docker
chmod -R a+rX extensions
# .env
COMPOSE_FILE=compose.yml:compose.extensions.yml
```

An extension is code run in the browser of whoever looks at the dashboard,
in front of the rows it is given: install one you have read. The folders
are read when the instance starts, and Administration's Health lists them,
with each one left out and why. The instance serves their files to anyone
who asks, as it does its own: an extension holds no secret. With
several API processes, each one reads the folder: give them the same. The
backups do not hold it.

### Address people open (`PUBLIC_URL`)

HTTPS origin for mail links, cookies, API docs, cert CN, passkeys.
`TLS_NAMES` adds SAN names/IPs only.

| `PUBLIC_URL`                          | Works                                   |
| ------------------------------------- | --------------------------------------- |
| Hostname (`https://grid.example.org`) | HTTPS, TOTP, passkeys (once CA trusted) |
| IP alone                              | HTTPS, TOTP; no passkeys (WebAuthn)     |

LAN + passkeys: name in DNS/`/etc/hosts`, `PUBLIC_URL=https://grid.lan:3000`,
IP in `TLS_NAMES`.

The stack publishes port 3000, so `PUBLIC_URL` names it
(`https://grid.example.org:3000`). To publish on 443 with no proxy in
front, add a file of your own beside the others, name it in `.env`
(`COMPOSE_FILE=compose.yml:compose.port.yml`), and drop the port from
`PUBLIC_URL`:

```yaml
# compose.port.yml
services:
  app:
    ports: !override
      - "443:4000"
```

### Behind a reverse proxy

Set `PUBLIC_URL` to the address people open at the proxy, and
`TABLEURDB_TRUSTED_PROXIES` to the address or range the proxy connects
from. Publish the instance's own port on the loopback only
(`COMPOSE_FILE=compose.yml:compose.proxy.yml` in `.env`). The proxy passes
the `Host` people asked for, upgrades `/ws`, and leaves it open 30 s or more
with nothing said (a ping goes every 25 s): else live updates stall
("Connection lost" after 10 s).

It reaches the instance, on the same port, in one of two ways:

| The proxy is                                             | It forwards to                                | Set                                                                                                             |
| -------------------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| On another machine                                       | `https://<instance>:3000`                     | The proxy trusts the instance's authority (`/tls/authority.crt`) or your certificate, and keeps verification on |
| On the same machine, or a container on the stack network | `http://127.0.0.1:3000`, or `http://app:4000` | `TABLEURDB_PROXY_ALLOW_PLAINTEXT=true` (from 0.26.0 on, ADR 0199); or HTTPS, as above                           |

In clear, the instance serves a request only when it comes from a declared
proxy, over the loopback or a private network, and says
`X-Forwarded-Proto: https`. Anything else in clear is redirected to HTTPS.
Between two machines, keep HTTPS: whoever reads that network would read
passwords and rows. Administration › Security › Relaxed requirements lists
the option while it is on.

With Caddy, in a container on the stack's network (Caddy and Traefik send
the headers by themselves):

```caddyfile
grid.example.org {
	reverse_proxy app:4000
}
```

With nginx, in the `http` block:

```nginx
map $http_upgrade $connection_upgrade {
  default upgrade;
  ''      '';
}
server {
  listen 443 ssl;
  server_name grid.example.org;
  ssl_certificate     /etc/nginx/tls/cert.pem;
  ssl_certificate_key /etc/nginx/tls/key.pem;
  client_max_body_size 0;  # the instance has limits of its own

  location / {
    proxy_pass http://app:4000;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
  }
}
```

A page that redirects for ever means the proxy was not recognised: the
application's log says why, once, with the address it came from. A proxy
installed on the host itself reaches the container from the Docker
network's gateway, not from `127.0.0.1`: declare that network's range, as
`docker network inspect tableurdb_internal` gives it.

The instance speaks HTTP/2 to whoever offers it and HTTP/1.1 to the rest,
on the same port (ADR 0196): a proxy may forward in either. The upgrade of
`/ws` is HTTP/1.1.

Published directly, leave `TABLEURDB_TRUSTED_PROXIES` empty. Behind a proxy
that is not declared, all clients share one rate-limit and sign-in address.

### Out through a proxy

Where a server leaves the network through a proxy alone, name it in `.env`:

```sh
TABLEURDB_OUTBOUND_PROXY=http://proxy.example.org:3128
# Reached without it: names, *.domains, IP addresses, CIDR ranges.
TABLEURDB_OUTBOUND_PROXY_EXCEPT=sso.example.org,*.corp.example
```

A proxy that asks for an account takes it in the address,
`http://user:password@host:port`, each character other than a letter or a digit
percent-encoded (`@` is `%40`), or in a file that
`TABLEURDB_OUTBOUND_PROXY_FILE` names ([Secrets from files](#secrets-from-files)).
**Administration › Settings** shows the proxy in force, without the account.

| Goes through it                                                      | Does not                                                          |
| -------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Webhooks, automations' calls and scripts, notifications, heartbeats  | Mail (SMTP), client databases, syslog collectors                  |
| Single sign-on by OpenID Connect or GitHub, HTTPS collectors, traces | A name without a dot, such as the stack's own `rustfs`            |
| An S3 object store, imports from a link, the release check           | A private address (`10.1.2.3`), and what the second setting names |

The proxy must allow `CONNECT` to port 443 of what the instance calls. It
learns the names called, never what is said. A name the instance's own network
does not know is found by the proxy: **have it refuse the addresses of your
network**, which the instance cannot check for such a name. With Squid:

```
acl own dst 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16 127.0.0.0/8 fc00::/7 fe80::/10
http_access deny own
```

A delivery that fails says "Proxy unreachable", or what the proxy answered:
`HTTP 407 (proxy)` asks for an account, `HTTP 403 (proxy)` does not allow that
host. "TLS error" on every call is a proxy that opens the encryption: trust its
authority with `NODE_EXTRA_CA_CERTS`
([Authorities of your own](#authorities-of-your-own)).

### Offline

Nothing leaves the instance unless an operator or an administrator points
it somewhere: mail, single sign-on, an object store, client databases,
webhooks and automations' calls, the files they follow, the hosts of applications that
introduce themselves (none by default), notification channels, the trails'
collectors, traces (OTLP), an error store, the release check (Health, off by default), and
the map's tiles (fetched by the browser, none by default). An import from
Airtable calls `api.airtable.com` with the token the person gives, and reads the
attached files, without it, at the addresses Airtable answers with
(`v5.airtableusercontent.com` today): a proxy or a firewall that names the hosts
to reach needs both. Offline, those fail; the rest works.

To install or update a machine with no way out, start on one that has it,
with the same processor: `tableurdb.tar.gz` unpacked, `.env` filled in, then,
in `docker/`:

```sh
docker compose pull
# An image loaded from a file has no digest: checked here, it goes by its name.
for image in $(docker compose config --images | grep @); do docker tag "$image" "${image%@*}"; done
sed -i 's/@sha256:[0-9a-f]*//' compose*.yml
docker save $(docker compose config --images | sort -u) | gzip > tableurdb-images.tar.gz
```

On the other, with that `tableurdb` folder:

```sh
docker load -i tableurdb-images.tar.gz
docker compose up -d
```

### Imports / exports / snapshots / restore points

| Limit                 | Default                                        | Range            | Notes                                                                                                                              |
| --------------------- | ---------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Rows an import holds  | 1_000_000                                      | 100k–10M         | 256 MiB for CSV and TSV, 64 MiB for Excel, 20 MiB for JSON or a calendar; file kept ≤ 2 h, its rejected rows (10,000) as an export |
| Rows an export writes | 1_000_000                                      | 100k–10M         | export kept 24 h; XLSX ≤ 1,048,575 (one sheet)                                                                                     |
| Files of a view       | 50,000 files, 2 GiB                            | —                | one archive, kept 24 h; refused past either, before any is read                                                                    |
| Snapshot rows         | min of import/export caps                      | —                | archive ≤ 2 GiB, ≤ 32 GiB inflated; kept 24 h                                                                                      |
| Restore points        | 20/base by hand, 14 by itself, 30 days (≤ 365) | Security, Policy | live with instance; each takes the room of its base, files included                                                                |

The rows an import holds and an export writes are set in Administration ›
Instance › Limits and usage. `IMPORT_MAX_ROWS` and `EXPORT_MAX_ROWS` fix
them instead, within the same range: the page then shows the environment's
value and offers no field. How long the file of an export, of a view's files or
of a snapshot is kept is set there too, from 1 hour to 7 days.

Imported snapshot history is not trusted: rows come back as drafts; claimed
status/date refused. Restore points / base&table copies keep dates, authors,
status, comments (ADR 0122), and each table's status circuit (ADR 0167);
downloaded files do not. A signed row restores without its signature, as
closed as it was: locked, in the compliance circuit.

### Scripts in automations

Off until Administration → Security → Policy allows. Isolated process: no env, no
network, no disk write; max 4 concurrent; 128 MiB process / 64 MiB script;
10 s; share a minute per automation. Calls to URLs leave from the app
(public HTTPS only). Secrets sealed with `AUTH_ENCRYPTION_KEY`.

```bash
docker compose exec app tableurdb scripts check
```

### What takes rows out of a base

Reading rows and taking them out are two permissions (ADR 0129). Owner,
editor, commenter and viewer give both **Export** (`data.export`) and
**Reach by a token** (`api.access`); reader, contributor and validator give
neither (ADR 0131); a made role gives them only when ticked, since a permission
a version adds goes to no made role. What is made in someone's name acts by
their roles when it runs: it pauses while they lack what it asks or are
disabled, and is never deleted for it. A token never decides who
reaches a base, whatever its role (ADR 0151): giving, ending or taking
away a role, an invitation, and the members' list ask a person.

| Way out                                                               | Asks of its maker, when made and when used                              |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| A token: REST API, MCP, an application                                | `api.access`, then what each call asks; reading rows: `data.export` too |
| A view's file, a calendar feed, a base's snapshot                     | `data.export` (snapshot: and `base.manage`)                             |
| A view printed (never by a token)                                     | `data.export`                                                           |
| A view's public link (a form's asks `publish` alone)                  | `publish`, `data.export`                                                |
| An answer to a form corrected by whoever sent it, by the form's link  | `rows.write`, `publish`, `data.export`                                  |
| The rows of another table a form offers, by their names               | `rows.read`, `publish`, `data.export` on that table                     |
| A link that has a row completed, by a form                            | `rows.write`, `publish`, `data.export`                                  |
| A base's public link                                                  | `base.manage`, `publish`, `data.export`                                 |
| A dashboard's public link: its figures, no row                        | `dashboards.manage`, `publish`, `data.export`                           |
| A webhook                                                             | `webhooks.manage`, `data.export`                                        |
| An automation that mails, calls, posts, runs a script, or copies rows | `automations.manage`, `data.export` on each table it reads              |
| An automation that makes links to have rows completed                 | the same, and `rows.write`, `publish` on the table of those rows        |
| A table copied with its rows, into its base or another                | `schema.manage` on both, `data.export`, and no field or row rule there  |
| A base copied, or a restore point read back as a new base             | `base.manage`, `data.export`                                            |

A view's public link shows the view as it is now, with its maker's rights,
but for the fields its table gained since: those wait until someone who could
have made the link shows them (ADR 0245).
A link kept to signed-in people (ADR 0261) asks the same of its maker, and of
whoever opens it a session on this instance, whatever their roles.
**Administration › Security**, "Public links", can ask it of
every link. Where sign-up is open, that is anyone who signs up.
Its filter, its hidden fields and its form are therefore changed only by
someone who could have made that link: `publish` (and `data.export` for
rows), and no field or row rule on the table (ADR 0198). Anyone who may
change the view changes the rest of it, and all of it once it has no link.
A link that has a row completed (ADR 0266) counts among those of its form,
which then asks `rows.write` too of whoever changes it. So does an automation
that makes such links (ADR 0267), switched off or not. So does a form whose
answers may be corrected (ADR 0308), once a link opens it.
What a field shown there is worked out from says as much as the settings that
show it. Where someone else's link, feed, dashboard, webhook or automation
shows, counts or filters on a formula, a lookup or a rollup, only someone who
reads all it would then hold, and may let it out the same way, changes how it
is worked out (`field_in_shared_filter`), or brings it back from the trash; and
so for the primary field of a table, by which its rows are named wherever they
are linked (`primary_field_held`), for a field a public form would come to
require or whose values it would hold once each, for a rule that would refuse
its answers, for another type or zone given to one that a figure counts or
groups by, and for a circuit redrawn so that rows change state or that a link
to a row shows one field more. A view or a dashboard whose links would open
again comes back from the trash at the word of someone who could make them.
Whoever a rule keeps from part of a table changes none of its fields (ADR
0310). A calendar feed whose view names no day keeps the date field it began
with, and tells nothing once that field is gone: name the day in the view, or
renew the feed's address. While somebody else subscribes to a calendar, only
someone who sees the whole table and may export it changes its filter, its
dates and its title, or brings it back from the trash (`view_fed`). The place
and the fields an event says besides are chosen with the address, by whoever
has it, among those they may export: each change is on the trail. An
automation runs as whoever last saved it, and a webhook sends as whoever last
said what it sends (its events, filter, fields and values): each then takes out
what that person may, and pauses when they may not.

Each reads through the roles that give the export, and no other: what
someone reads through another role stays in the application (ADR 0179).
For a token, that covers files, comments, row counts, a base's activity
and the trash as well as rows; for an automation, its conditions.

Within the reader's own reach on purpose: the grid's copy, a printed row, a
field copied with its values (hidden under column rules until opened, and in
the views that hide the field), the
application's API console, dashboards, a notification's mail.

## When no administrator can sign in

```sh
docker compose exec app tableurdb admin recover --email ada@example.org
```

Prints a one-hour password-set link (ADR 0082). Options:

| Flag                      | When                                                   |
| ------------------------- | ------------------------------------------------------ |
| `--clear-factors`         | Lost second factor, or lost `AUTH_ENCRYPTION_KEY`      |
| `--create "Ada Lovelace"` | No account / SSO-only account needs a password account |
| `--any-address`           | Sign-in address list blocks you (empties it)           |

On the sign-in trail as CLI. Re-run replaces the link only.

## Update TableurDB

Back up first, and keep the image the stack runs until the new version
has started: it is what a refused upgrade goes back to.
In the folder that holds `tableurdb/`:

```sh
curl -fsSL https://github.com/tableurdb/tableurdb/releases/latest/download/tableurdb.tar.gz | tar -xz
cd tableurdb/docker
docker compose run --rm --no-deps app tableurdb settings check &&
  docker compose up -d
```

The check reads your `.env` with the new version and names the line it
refuses, while the version you have still runs and nothing has changed:
correct that line, then run the last command again.

The archive replaces the release's own files and nothing else: `.env`, `secrets/`,
`own-tls/`, `own-ca/`, `managed-ca/`, `data/` and the files you added stay. A line you
changed in one of the release's files is lost: keep it in a file of your
own, named in `COMPOSE_FILE`. With a PostgreSQL of your own, run the owner's
`prepare` first when the application has a role of its own.

**From a version before 0.32.0** there is no upgrade: 0.32.0 began the
database's schema anew (ADR 0222). It refuses a database made before, and
changes nothing in it. [Install](#install) TableurDB beside it, then bring
each base over in a file: export it with the version you have (the base's
menu, with its data), and in its `snapshot.json` write `tableurdb.base` in
place of `anygriddb.base`, the first value:

```sh
unzip base.anygriddb.zip snapshot.json
sed -i.bak 's/"anygriddb\.base"/"tableurdb.base"/' snapshot.json
zip base.anygriddb.zip snapshot.json
```

Import it from the list of bases. Its tables, rows, links, views, dashboards
and files come in; accounts, automations and the change trail do not.

### From the sources, and when an upgrade stops

From the sources: `git checkout v$version`, `scripts/build-image.sh`, then
`docker compose up -d` in `docker/`.

Read notes before major (or minor before 1.0). Migrations run in one-shot
`prepare` under a lock; failure → app does not start
(`docker compose logs prepare`). Its log names the migration that failed
and says whether this start kept the ones before it: then the version
that ran before no longer starts on the database. PostgreSQL's log
says what it refused (`docker compose logs db`): correct that and start
the version again. A channel told of `migration.failed` is given the
migration's name: at once where the application migrates as the tables'
owner (a PostgreSQL of your own), and at the application's next start
in the bundled composition, whose `prepare` holds neither the channels'
secrets nor a way out to them. A `prepare` stopped mid-way (killed, the
host restarted) keeps nothing of the migration it was running, and the
next start runs it again; if it was waiting on a lock, PostgreSQL keeps
its session until the lock comes, and the next start waits behind it
(`pg_stat_activity` shows both). Started without the check above, a version
that refuses a setting stops after `prepare` has run: `docker compose logs app`
names the line. Correct it and start again with the new version, since the
version before no longer opens the database. A release that needs a pre-step refuses
with "Upgrade refused" and changes nothing (ADR 0106): start the previous
version, do the step, upgrade again. When the refusal says what the upgrade
would change and that it may be accepted (ADR 0131), read it, then set
`TABLEURDB_ACCEPT_UPGRADE` in `.env` to the
migration it names (`0004`; several by commas) and start again; remove it
once the upgrade has run. A version older than the database refuses to
start ("migrations this version does not know"), whatever role it signs in
as: start the version the database was brought to, or restore the backup
taken before it.

Version: Administration → Instance → Health, or
`docker compose exec app tableurdb version`.

`docker compose exec app tableurdb help` lists the commands of an instance.
For a script that runs one: it exits 0 once it did what it was asked, 1 when
it failed, was refused or found something wrong, and 2 when it was asked
wrongly (an unknown command or option, or something it needs left out).

### Links of rows already in the trash

Rows trashed before link recovery existed come back without one-to-many
keys. Once after upgrade:

```bash
docker compose exec app tableurdb trash recover-links --dry-run
docker compose exec app tableurdb trash recover-links
```

Adds trail entries only; idempotent; skips locked/signed since.

## The application's database role

Compose: `POSTGRES_USER` owns tables — only `prepare` uses it. App signs
in as `tableurdb_app` (password on `service_certs`, no table ownership).
That role cannot rewrite trails or locked/signed values. It is given
rights on what `POSTGRES_USER` owns, at each start: what someone else makes
beside it (a view for a report, a table, an extension) stays theirs, and
stops no start.

Stolen app credentials can still forge events/signatures, unlock, drop
tables, erase accounts, or purge past a year — each leaves an irremovable
event. Ship the sign-in trail out, keep backups out of reach, guard
`POSTGRES_PASSWORD`.

If `prepare` stops on `role "tableurdb_app" does not exist`:

```sh
docker compose restart db
docker compose up -d
```

Missing file-field index (an interrupted build): named in start log;
`docker compose run --rm indexes`. The same command builds the index a view
sorted by a field reads by, on a table over 64 MiB, which the app does not
build while the table's writes would wait (ADR 0195): the start log says how
many wait, and Health opens the alert "Indexes waiting for the tables'
owner", mailed to administrators, until they are built.

## Backups

The instance makes its own, through the service `backup` of
`compose.yml` (ADR 0197). In Administration → Instance → Health: every day
or every week at an hour, or at once; the days they are kept; an
[age](https://age-encryption.org) public key to encrypt them to. Nothing is
scheduled until someone does it there.

They go to the volume `<project>_backups_data`, on the same disk as the
rest: that disk lost, they are too. Give them another, in `docker/.env`,
its folder owned by the user 1000:

```sh
sudo install -d -o 1000 -g 1000 -m 700 /mnt/backups
# docker/.env
BACKUP_SERVICE_DIR=/mnt/backups
```

or take them out, each a folder `<project>-<UTC instant>`:

```sh
docker compose exec backup ls /backups
docker compose cp backup:/backups/tableurdb-20261212T020000Z .
```

- `BACKUP_AGE_RECIPIENT` and `BACKUP_KEEP_DAYS` in `docker/.env` win over
  Administration. Set them where an administrator's account must not be
  able to change who reads the backups, or for how long they are kept.
- An hour missed (the machine was off) is made up once. A backup that
  failed waits for the next hour, or for "Back up now"; why is in
  `docker compose logs backup`.
- An age key of either kind is taken: `age1pq1…`, some 2,000 characters
  long, which `age-keygen` makes since age 1.4, or the short `age1…` of
  before. A backup made to a long one is read back with age 1.3 or later.
- `docker compose ps` says the service healthy while the instance hears
  from it, and unhealthy after two minutes of silence.
- Not started without a fifth more room than the last one took.
- Not in it, as with the script below: `AUTH_ENCRYPTION_KEY`, and the files
  of an object store outside the stack.
- Not wanted: `docker compose up -d --scale backup=0`.

From the host instead:

```sh
scripts/backup.sh
```

Writes `data/backups/<dated>/`: `database.dump`, `files_data.tar.gz`,
`tls_data.tar.gz`, optional `rustfs_data.tar.gz`, `SHA256SUMS`. External S3
is not included (script says so). Failed/stopped runs leave no partial
folder. Owner-only perms. `AUTH_ENCRYPTION_KEY` is **not** in the backup —
keep it elsewhere. The instance keeps serving: the database is dumped
first, so a file sent while the files are copied is one it does not name
yet, which the next backup keeps.

Optional encryption, with `age` on the host:

```sh
# docker/.env
BACKUP_AGE_RECIPIENT=age1…
BACKUP_KEEP_DAYS=30   # optional; this stack's folders only
```

```cron
15 2 * * * cd /srv/tableurdb && scripts/backup.sh >> backup.log 2>&1
```

Health shows last runs, whoever made them; admins alerted after failure or
36 h without success (configurable; six days more when every week). Other
backups can report:

```sh
docker compose exec app tableurdb backups record \
  --name nightly-2026-11-13 --started 2026-11-13T02:15:00Z
```

Restore either kind (same `AUTH_ENCRYPTION_KEY`):

```sh
scripts/restore.sh data/backups/tableurdb-20261108T021500Z
BACKUP_AGE_IDENTITY=/path/to/tableurdb-backup.key \
  scripts/restore.sh data/backups/tableurdb-20261108T021500Z
```

On a new machine, put the same release's `docker/` and `scripts/` and the
`.env` in place, then restore: nothing needs to be started first.

Checks sums → decrypt → room for two copies → restore to temp DB →
`keys status` → cut over; previous data removed only when healthy. Exit 3 =
key mismatch, 4 = no room, 5 = an earlier restore was settled and this one not
begun (below), 129, 130 or 143 = stopped by a signal (HUP, INT, TERM), 1 =
other. `--in-place` when disk cannot hold two
copies (failure not undoable; the key is first tried and the structure
restored, empty, beside the database in service). `--keep-store-files` for
backups without object-store files. `RESTORE_START_SECONDS` default 600.

A restore that fails before TableurDB has served what it gave puts back what
was there. Once it has served it, people may have written in it: nothing is
undone, and the message says so.

After a restore that was cut (a session closed, a process killed, a machine
that stopped), run the script again: it first settles what that one left, by the
same rule.

- **TableurDB had not served it:** what was there before is put back, even when
  the run is then refused, and the run goes on with its own backup. Until then
  TableurDB may be stopped, or refuse to start on data put back by half:
  `no connection to its database (42501)`.
- **TableurDB had served it, and is healthy:** that restore is finished, what was
  written since stays, and the run ends there, with 5. Run it once more only to
  replace all of that by the backup.
- **TableurDB had served it, and is not healthy** (stopped included): nothing
  changes, and the run ends with 5. Both copies are kept, the one from before as
  the database `tableurdb_restore_old`. Once TableurDB is healthy, run the
  script again to remove that copy; or give `--replace-served` with a backup to
  put in place of what was served, and of what was written in it since.

What the backup held as still to come is done once more, though it was done
since: the runs an automation had waiting, a mail or a delivery in the queue.

### What others add to the database

A backup holds all of it: an extension, a view or a schema for reports. It
is made by the role `tableurdb_backup`, which reads everything and changes
nothing (ADR 0160). Its password, made at the start, is in a volume only
the database and the backup service mount; the script signs in through the
container's socket.

A restore puts it back as `POSTGRES_USER`, which then owns it: give views
and schemas back to their owner and readers. Extensions are made again
from the server's own files; one this PostgreSQL does not have refuses the
restore before anything changes: run an image that has it. Event triggers,
publications, subscriptions, and foreign servers, tables and user mappings
are left out, named at the end, for an administrator to make again.

Both scripts act on the stack that `docker compose` runs in `docker/`: its
`.env`, and the files `COMPOSE_FILE` names there. A stack given its files
another way gives them the same options (`-p`, `-f`, `ENV_FILE`: see the
scripts' first lines).

Per-base export: Settings → `.tableurdb.json` / `.tableurdb.zip` (ADR 0039).

## A PostgreSQL of your own

In `docker/.env`, the address, and the password apart (any character, single-quoted):

```sh
DATABASE_URL=postgres://tableurdb@pg.example.net:5432/tableurdb?sslmode=verify-full&sslrootcert=/managed-ca/ca.pem
DATABASE_PASSWORD='…'
```

Then, with the authority of the server's certificate when your system does
not trust it (most managed services give theirs):

```sh
mkdir -p managed-ca && cp provider-ca.pem managed-ca/ca.pem
# .env, in place of the bundled PostgreSQL's stack
COMPOSE_FILE=compose.managed.yml
```

and `docker compose up -d`.

- PostgreSQL ≥ 16 (17/18 recommended); no extension.
- The server's own address, or a pooler's in session mode, which must lend
  the connections counted below (PgBouncer's `default_pool_size` is 20). A
  pooler that lends a server for each transaction (PgBouncer in transaction
  mode, a provider's pooled address) is refused at the start and by
  `prepare`: it breaks the bus and the locks the queue and the migrations
  hold (ADR 0172).
- TLS: `sslmode=verify-full` (or `verify-ca` / `require` / `ssl=true`
  without `uselibpqcompat=true`). Refused otherwise (ADR 0030).
- The server's, the database's or the role's settings (`postgresql.conf`,
  `ALTER DATABASE … SET`) change nothing TableurDB reads or writes: each
  connection sets its own zone (UTC), date style (ISO), string escapes
  (`standard_conforming_strings`), isolation (read committed), search
  path (`public`), `jit = off` and no limit on staying idle
  (`idle_session_timeout = 0`: some wait on purpose, to hold a lock or to
  listen) before its first statement. A schema of the role's name, as
  PostgreSQL advises for a role's own objects, takes none of TableurDB's.
- Account owns the DB; creates tables + `graphile_worker` / `tableurdb_sync`. Alone
  it signs the app in as table owner (warned in log/Health).
- Up to 25 connections a process by default: `DATABASE_POOL_MAX` (4–64, default 10) for what people ask, 13 for the queue, one to listen, one for its lock.
  A base's export, copy or restore point holds one of them while it reads
  the base at one instant, and an automation while it imports the file it
  follows: keep `JOB_CONCURRENCY` below it. An Airtable base with many files
  holds one of its places for hours, and a restart ends that import and removes
  what it began.
- Backups: provider tools + copy `files_data` / `tls_data` yourself.

### A role of its own for the application

Once, as server admin (replace `tableurdb` with the owner role):

```sql
CREATE ROLE tableurdb_app LOGIN PASSWORD '…'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT tableurdb_app TO tableurdb WITH INHERIT FALSE, SET TRUE;
```

Before each new version, migrate as owner: its address, then its password
(an empty line when the address holds it).

```sh
read -rs DATABASE_URL && read -rs DATABASE_PASSWORD
export DATABASE_URL DATABASE_PASSWORD
docker compose run --rm --no-deps -T -e DATABASE_URL \
  -e DATABASE_PASSWORD -e DATABASE_PASSWORD_FILE= app tableurdb database prepare
unset DATABASE_URL DATABASE_PASSWORD
```

Then `.env`'s `DATABASE_URL` names `tableurdb_app`, and `DATABASE_PASSWORD`
is its password. App refuses start until `prepare` ran.

## Provisioning with SCIM

1. Administration → People → Provisioning (SCIM): create token (shown once;
   works while maker is active admin).
2. IdP SCIM 2.0 app: base `https://<address>/scim/v2`, bearer token.
   Okta: "SCIM 2.0 Test App (Header Auth)", push users/groups,
   `userName` = email. Entra: Automatic provisioning; map UPN/mail →
   `userName` / `emails[type eq "work"].value`.
3. Assign groups roles on bases or tables in each base's settings, or on
   bases in Administration → People → Groups.
4. For a row rule that names a person's attribute (their ward, their
   department), add it in Administration → People → Attributes and bind it
   to a field of the enterprise extension (`department`, `division`,
   `organization`, `costCenter`): the provider's value is kept at each
   provisioning, and is the provider's to change. A value set by hand on
   an account's page is told to the owners of each base whose rules name
   the attribute, as a role given is; an administrator's own asks a
   reason first. Removing an attribute names those bases before it is
   confirmed, and tells their owners.

- Accounts keyed by email; provisioned user takes existing account.
- Local groups (ADR 0070) are invisible to IdP; same name → refused.
- Deactivate ≠ erase. Erase refuses SCIM-managed accounts; last active
  admin cannot deactivate via SCIM or erase self.
- An account whose address `ADMIN_EMAILS` lists keeps that address, and is not
  erased, while it is listed: left free, it would make an administrator of
  whoever signs up with it. Take it out, restart, then delete or move the
  account; disable it meanwhile. The provider's change of address is answered
  400 (`mutability`), and nothing else of that request is kept.
- A request that deactivates an account does so whatever address comes with
  it: an address the account cannot be given (none at all, already used, or in
  place of one that is listed) is left out, and the answer shows the one it
  keeps.
- SCIM sets no password (OIDC/SAML sign-in). Rate limit 600/min/address.

## The administration API

ADR 0086. Token under Administration → Connections → Administration API
(name, TTL, scopes `accounts` / `invitations` / `settings`; proof required
to create). OpenAPI: `/api/v1/admin/openapi.json` (no token).

```bash
curl -sS -X PATCH https://<address>/api/v1/admin/settings \
  -H "Authorization: Bearer $TABLEURDB_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"maintenance": true, "banner": "Back at noon"}'
```

Token dies with maker's admin role; trails under their name. Cannot do
proof-guarded acts; new accounts are never admins / have no base role.
Writable settings: `maintenance`, `banner`, `defaultLocale`,
`defaultTimeZone`, `weekStart`, `attachmentMaxBytes`, `releaseCheck`, alert thresholds. The answer gives every
setting; only these keep their names between two major versions. Not the map's tile
server: it learns which places people look at, and is set on screen.
Env-held settings refused. Base/API/SCIM tokens and sessions do not open this API.
Rate limit 600/min/address.

## Several API processes

Supported shape: **one** API process. Multiple behind a balancer:

- Rate limits are counted in PostgreSQL, so they hold across processes. Set
  `TABLEURDB_TRUSTED_PROXIES` so each client is counted by its own address.
- Failed sign-ins are counted in PostgreSQL too, an account's and an
  address's with no account (ADR 0158), so a lock holds across processes
  and after a restart. Guesses sent together take turns in each process:
  as many as there are processes may be compared at once.
- An account's live connections and its queued or running jobs are
  counted in PostgreSQL, one account at a time, so "Limits and usage"
  holds for the whole instance: a socket past the limit is refused
  (1013) on whichever process it reaches, and of two jobs asked at once
  on two processes the one past the limit is refused.
- WebSocket presence per process; row fan-out via `LISTEN`/`NOTIFY`.
- An upgrade stops every process before the first of the new version
  starts: a worker of a version before 0.19 holds no lock, and its jobs
  would be taken for a stopped process's (ADR 0170).

Balancer: `/ready` (Postgres ≤ 2 s) / `/readyz` (+ migrations). `/health` /
`/healthz` = process up. See [Health](integrations/health.md).

A stop (`docker compose stop`, an update, `systemctl stop`) ends in order,
with pages open too: new requests are refused and each page told to connect
again, what is under way is given ten seconds to end, a long download or a
stream of events is cut after that, and the jobs that were running are put
back for the next start. The process ends within twenty seconds: leave its
supervisor thirty, as the shipped files do.

While PostgreSQL gives no connection (down, refusing the sign-in, or out
of connections), a request answers `503 database_unreachable` with
`Retry-After`, and has done nothing; the process stays up and takes the
database back on its own once it answers, its jobs and realtime with it.
A pool can wait up to 30 s to open a connection to a server that neither
answers nor refuses. A request whose connection PostgreSQL ends under it
(it stops, restarts or crashes mid-statement, or the network breaks)
answers the same: what it had not committed went with the session. A
server that keeps its connections and stops answering (a host that
froze, a stalled disk, a failover that drops what it is sent) is waited
for as long as the statement's own time limit and 5 s more, 20 s for a
read of rows and 65 s for anything else: the request then answers the
same, and its connection is closed rather than kept for a server that
may never speak again. A job's statement on the queue's pool is given
up at the same 65 s, and that connection closed, so a frozen server
does not hold the jobs that follow. In both cases only a request whose
commit was on its way cannot know whether it was kept. Before its own
work a request waits at most 2 s for the limits Administration set and
2 s for its count, and goes on without them (the limits as shipped,
counted by its process); `/ready` and `/readyz` wait 2 s for what they ask. Every
connection TableurDB keeps open, the pool's, the queue's, the one
realtime listens on and one that builds an index, also has the system
check that its server is still there once it has said nothing for 30 s:
one whose host is gone is found some 10 s later and the connection
opened again, where a connection that only listens would never have
known.

While another change holds what a request needs (an index being built,
a field converted, an option renamed in a table of many rows), the
request waits for it up to 15 s, then answers
`503 database_busy` with `Retry-After`, and has done nothing. So does one
of two changes that wait for each other. The log holds what PostgreSQL
said (SQLSTATE `55P03`, `40P01` or `40001`): one now and then is ordinary;
many at once come from a transaction left open, which `pg_stat_activity`
shows.

A full disk refuses writes, never what was written. The files' volume:
an upload, an export or a snapshot answers `507 instance_storage_full`
and keeps nothing of the file; the alert `storage_full` (`disk.low` on
the channels) opens at 90 % used, by default, and closes once there is
room. PostgreSQL's volume: a write answers `507 database_full` while
PostgreSQL can still say so, the one it was writing for when it stopped
included, each counted in `tableurdb_database_full_total`; once it
cannot write its log it stops and restarts until there is room, and
meanwhile every request answers `503 database_unreachable`. Whatever it acknowledged is kept, and it
takes up again on its own within half a minute of room being made: free
space or grow the volume, nothing else. TableurDB cannot read that
volume's free space: watch it from the host.

## Limits and usage

Administration › Instance › **Limits and usage** lists every limit the
instance keeps, where it is set (TableurDB, the environment, Settings),
and what is used of it where it is counted: for each kind of request,
the most one address sent over this minute and the one before, and how
many addresses were refused; for jobs, the most one account holds. Counts
only, never an address or an account. An IPv6 address counts with the
others of its `/64` network (ADR 0159).

The requests a minute, per address, are set there, each between a floor
that still protects the instance and a top that still protects the
database; a limit left at its shipped value follows a later version's.
Every process reads a change within five seconds. Raise one when many
people share an address (an office behind one proxy, with
`TABLEURDB_TRUSTED_PROXIES` set). Answers to public forms have their own, 60 as
shipped: each writes a row. Lower it when a program fills a form, raise it before
a hall answers together. The sign-in trail says who changed the
limits; the log line `limits changed` holds the values before and after.

A request past its address's rate is answered 429 with the code
`rate_limited`, and `Retry-After` says how many seconds of the minute are
left; to a SCIM client the 429 is a SCIM error. In the app, the person
reads that too many requests came from their network, and to wait.

## How much a read may hold

≤ 64 MiB rows per request; ≤ ¼ heap for all reads (ADR 0110).
Over → `page_too_large` (400) or `reads_busy` (503). Client gone →
`request_closed` (499) at info. Exports/snapshots/automations not counted.

A read whose client is gone (a tab closed, a filter changed meanwhile) is
stopped in the database too, own or client's, and gives its connection back.
PostgreSQL's log then says `canceling statement due to user request`. The
server is told on one more connection, for that moment (PostgreSQL, MySQL,
MariaDB; SQL Server and Oracle on the read's own). A write goes to its end.

## Recovery objectives (RPO / RTO)

| Objective | With the scripts                                                                            |
| --------- | ------------------------------------------------------------------------------------------- |
| **RPO**   | Time since the last backup that succeeded (~24 h when every day); WAL archiving shortens it |
| **RTO**   | `scripts/restore.sh` on a spare + DNS/LB cutover; measure once                              |

Restore onto a spare after every major upgrade.

## Shipping logs to a collector

JSON on stdout (pino). Point your collector at it. No third-party SDK;
metrics/OTEL opt-in below.

Errors log `type`, `code`, PostgreSQL `constraint`, `stack` — not the
message (it may quote values). Search by `code`. Administration → Instance
→ Logs keeps recent lines in process memory (ADR 0087); full history is
stdout.

## Sign-in events to a collector

Failed sign-ins, locks, account/role/settings/token events: ids and codes,
never email/secret. Each collector reads the sign-in trail after the last
event it took (ADR 0175): one that is away keeps its place and gets what
it missed once back, in order. An event may arrive twice, with the same
`id`; `occurredAt` is when it was written. Needs the index
`auth_events_write_order`: `docker compose run --rm indexes` when the app
does not own tables.

- **HTTPS webhook** (ADR 0056): Administration → Connections → Mail and sign-on. Private nets
  need Notifications allow-list, as for syslog; loopback/cloud metadata
  never accepted (ADR 0140). Signed as every call is:
  [Check who calls](integrations/webhooks.md#check-who-calls).
- **Syslog over TLS** RFC 5425 (ADR 0084): host/port (default 6514), optional
  CA PEM. Private nets need Notifications allow-list; loopback/cloud
  metadata never accepted (ADR 0105). Or pin in env (wins, ADR 0083):

```sh
SYSLOG_HOST=logs.internal
SYSLOG_PORT=6514
SYSLOG_CA_FILE=/own-ca/logs.pem   # compose.ca.yml mounts it
```

Facility `local0`, app `tableurdb`, msgid `auth`, the host name of
`PUBLIC_URL` as the sender: how a collector tells several instances apart
(syslog-ng keeps it with `keep-hostname(yes)`).
One message a connection, framed by its length (RFC 6587). No cleartext.

## The change trail to a collector

DB trails are rewritable by the table-owning role. Administration → Security →
Policy → Change trail → **Send to the collectors** ships batches (ADRs 0120, 0121,
0174): the change trail, signatures, and clients' tables' writes and steps,
metadata only, ≤ 20 events / ≤ 8 KiB syslog msgid `trail`, chained digests.
Needs indexes: `docker compose run --rm indexes` when the app does not own
tables. Admin shows last batch / waiting count (caps at 100k).

```sh
docker compose exec -T app tableurdb trail verify < trail.jsonl
```

`trail.jsonl` is what the collector kept, one message a line: the syslog line
as it came, its message alone, or the JSON object a collector writes with the
message in one of its fields. Other lines are passed over.

Exit 0 = intact; 1 = tampered/missing/duplicate contents, or a file that
holds no batch: nothing was checked. The report names
the batches this instance sent that the file does not hold, before its
first or after its last: what they carried was not checked, and a file of
one month is that month's check. A batch keeps the key that signed it,
which no rotation changes: keep previous keys in
`AUTH_ENCRYPTION_PREVIOUS_KEYS` while older batches are checked; without
its key a batch is reported as made with a key this instance no longer
holds. ~24 B/event in memory.

## Metrics and traces

Off until enabled (ADR 0018).

**Metrics.** `METRICS_TOKEN` (≥ 32 chars) or Administration → Connections →
Notifications (env wins). Without token, `/metrics` → 404.

```yaml
scrape_configs:
  - job_name: tableurdb
    scheme: https
    authorization:
      credentials: "<METRICS_TOKEN>"
    tls_config:
      ca_file: /etc/prometheus/tableurdb-authority.crt # /tls/authority.crt
    static_configs:
      - targets: ["tableurdb.example.net:3000"]
```

| Series                                                                                 | Meaning                                                                 |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `tableurdb_http_requests_total`, `tableurdb_http_request_duration_seconds`             | HTTP by route                                                           |
| `tableurdb_trpc_procedure_duration_seconds`                                            | tRPC by procedure/outcome                                               |
| `tableurdb_db_pool_connections`                                                        | pool open/idle/waiting                                                  |
| `tableurdb_db_query_duration_seconds`                                                  | own-DB query time (no statement label)                                  |
| `tableurdb_exact_total_duration_seconds`                                               | time to count every row, when the total is exact                        |
| `tableurdb_database_size_bytes` / `_reachable`                                         | size; 0 if DB down (`/metrics` still answers)                           |
| `tableurdb_database_unreachable_total`                                                 | DB connections not given, ended, or unanswered (requests and the queue) |
| `tableurdb_database_full_total`                                                        | statements refused for a full DB disk                                   |
| `tableurdb_storage_unavailable_total`                                                  | calls the object store could not serve                                  |
| `tableurdb_sso_unavailable_total`                                                      | sign-ons the identity provider did not serve                            |
| `tableurdb_error_store_unread_total`                                                   | reads of the error store's settings that failed                         |
| `tableurdb_mail_failed_total`                                                          | queued mail the relay did not take: retried / refused / gave up         |
| `tableurdb_source_operation_duration_seconds`, `tableurdb_source_operations_in_flight` | client-DB ops: ok / error / timeout / left (its reader gone)            |
| `tableurdb_job_duration_seconds` / `tableurdb_queue_jobs`                              | jobs; one that runs past four hours counts as failed until it ends      |
| `tableurdb_queue_jobs_released_total`                                                  | jobs a stopped process held: rerun / failed                             |
| `tableurdb_client_errors_total`                                                        | browser-reported failures                                               |
| `tableurdb_websocket_connections`, `tableurdb_websocket_refused_total`                 | sockets / refusals                                                      |
| `tableurdb_requests_limited_total`                                                     | 429s by rate limit: raise it, or find who                               |
| `tableurdb_automation_scripts_total`, `tableurdb_automation_runs_paced_total`          | scripts / pacing                                                        |
| `tableurdb_webhook_filters_refused_total`                                              | events a webhook's unreadable filter held back                          |
| `tableurdb_automation_fields_gone_total`                                               | automations held by a field they name that went                         |
| `tableurdb_acting_as_total` / `tableurdb_build_info`                                   | acting-as / version                                                     |
| `tableurdb_undeclared_permission_total`                                                | a check its way in did not declare: report it                           |

Plus process/node defaults. Starter alerts:

```yaml
groups:
  - name: tableurdb
    rules:
      - alert: TableurDBDown
        expr: up{job="tableurdb"} == 0
        for: 2m
      - alert: TableurDBDatabaseUnreachable
        expr: tableurdb_database_reachable == 0
        for: 1m
      - alert: TableurDBServerErrors
        expr: |
          sum(rate(tableurdb_http_requests_total{status="5xx"}[5m]))
            / sum(rate(tableurdb_http_requests_total[5m])) > 0.02
        for: 10m
      - alert: TableurDBSlowRequests
        expr: |
          histogram_quantile(0.95, sum by (le)
            (rate(tableurdb_http_request_duration_seconds_bucket[5m]))) > 2
        for: 10m
      - alert: TableurDBRequestsWaitForTheDatabase
        expr: tableurdb_db_pool_connections{state="waiting"} > 0
        for: 5m
      - alert: TableurDBBackgroundWorkBehind
        expr: tableurdb_queue_jobs{state="ready"} > 1000
        for: 15m
      - alert: TableurDBPagesFail
        expr: sum(increase(tableurdb_client_errors_total[15m])) > 5
```

**Traces.** `OTEL_EXPORTER_OTLP_ENDPOINT` (HTTPS) + optional
`OTEL_EXPORTER_OTLP_HEADERS` / `OTEL_SERVICE_NAME`. Or save under
Notifications. See [Errors and traces](integrations/errors.md).

## Acceptance checklist

Before opening the instance to users:

1. Release image pinned by digest; `PUBLIC_URL` + `AUTH_ENCRYPTION_KEY`; Health shows trusted cert path.
2. DB + files on encrypted storage.
3. SMTP test from Support (or invite/admin-created accounts only).
4. OIDC, SAML or GitHub: Test issuer/certificate (GitHub is checked as it is
   saved), then one real sign-in.
5. Optional SSO-only (admins keep a password).
6. Optional sign-in addresses + `TABLEURDB_TRUSTED_PROXIES`.
7. SCIM: push one user + group; assign a base role.
8. MFA scope; confirm enrollment gate.
9. Maintenance on briefly; non-admins signed out.
10. `scripts/backup.sh` + `scripts/restore.sh` on a spare.
11. SIEM webhook or syslog: test event arrives.
12. Scrape `/metrics` with `METRICS_TOKEN` over HTTPS.
