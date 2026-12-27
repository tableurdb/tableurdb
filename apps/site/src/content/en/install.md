---
title: Try it, then install it
name: Try and install
description: Try a demo with Compose, then install on Linux with Compose, Podman, or a systemd service. Free, MIT licence, no account to create.
lede: "One command opens a demo on your computer. An installation on a Linux server takes a few more. People use TableurDB in a browser, on any system. There is no account to create, and nothing to pay."
next:
  - { text: "Read the full installation guide", to: /docs/operations/install/ }
  - {
      text: "Ask a question",
      to: "https://github.com/tableurdb/tableurdb/issues",
    }
---

## Try it on your computer

You need Compose 2.26 or later. Docker Engine is the usual engine;
[Podman](/docs/operations/with-podman/) runs the same command. In a
terminal:

```sh
curl -fsSL https://github.com/tableurdb/tableurdb/releases/latest/download/tableurdb-demo.yml |
  docker compose -f - run --rm -T demo
```

It starts TableurDB with nine bases of made-up data, and prints the accounts to
sign in with. Open `https://localhost:3000`. Your browser warns about the
certificate, because the demo made it itself.

To remove everything:

```sh
docker compose -p tableurdb-demo down --volumes
```

The demo is not an installation. Do not keep real data in it.

On a Mac or on Windows, this demo is how you try TableurDB on the machine.
Using an instance someone else runs needs only a browser.

## Install it on a Linux server

Download the release and prepare its settings:

```sh
curl -fsSL https://github.com/tableurdb/tableurdb/releases/latest/download/tableurdb.tar.gz | tar -xz
cd tableurdb/docker
install -m 600 .env.example .env
```

Fill in five lines of `.env`:

| Line                  | What to write                                                         |
| --------------------- | --------------------------------------------------------------------- |
| `POSTGRES_USER`       | A name, such as `tableurdb`. Not `postgres`                           |
| `POSTGRES_DB`         | A name, such as `tableurdb`                                           |
| `POSTGRES_PASSWORD`   | `openssl rand -hex 24` makes one                                      |
| `AUTH_ENCRYPTION_KEY` | `openssl rand -base64 32` makes one. Keep a copy somewhere else       |
| `PUBLIC_URL`          | The address people will open, such as `https://grid.example.org:3000` |

Start it, then ask for the code that creates the first account:

```sh
docker compose up -d
docker compose exec app tableurdb install-token
```

Open your address and enter the code. You are the administrator.

Without Docker, [Podman](/docs/operations/with-podman/) runs the same
files.

## Without a container engine

On a Linux machine with systemd and no container engine, TableurDB runs as
a service built from the same release.
[The guide](/docs/operations/without-a-container/) gives the install, the
update, the backup and the restore.

## What machine

For daily work, 2 processors and 1.5 GB of memory held ten people and two
programs on a table of 100,000 rows. Images exist for Intel and AMD (amd64) and
for ARM (arm64), so a small board can run it.
[The measures](/docs/operations/what-machine/) are in the guide.

## Next steps

- [Your own certificate](/docs/operations/your-own-certificate/), or
  [a reverse proxy](/docs/operations/behind-a-reverse-proxy/)
- [Backups](/docs/operations/backups/)
- [Email and single sign-on](/docs/operations/email-and-single-sign-on-administration-or-the-environment/)
- [Without Docker, with Podman](/docs/operations/with-podman/)
- [Without a container](/docs/operations/without-a-container/)
- [Update to a new version](/docs/operations/update-tableurdb/)
