# TableurDB

**The spreadsheet that keeps track of every change.**

Edit SQL tables like a spreadsheet, and keep every change: who made it, when and why, who reviewed the row, and who signed it.

Open source, **MIT**, self-hosted, with no paid feature. On TableurDB's own PostgreSQL, or on the database you already run: PostgreSQL, MySQL, MariaDB, SQL Server, or Oracle.

The site is at <https://tableurdb.github.io>.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/tableurdb/tableurdb?sort=semver)](https://github.com/tableurdb/tableurdb/releases/latest)
[![CI](https://github.com/tableurdb/tableurdb/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/tableurdb/tableurdb/actions/workflows/ci.yml?query=branch%3Amain)
[![Quality gate](https://sonarcloud.io/api/project_badges/measure?project=tableurdb_tableurdb&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=tableurdb_tableurdb)

![The Samples grid of a made-up water-quality base, grouped by verdict: each sample, the day it was taken, and what was measured.](docs/images/grid.png)

## Try it

People use TableurDB in a browser. To try it on your own machine, one
command, with Compose (2.26+):

```sh
curl -fsSL https://github.com/tableurdb/tableurdb/releases/latest/download/tableurdb-demo.yml |
  docker compose -f - run --rm -T demo
```

It starts an instance on your own machine, fills it with made-up bases that show its features in use, the samples above among them, and says how to sign in at `https://localhost:3000` (the browser warns of its certificate, which it made itself). Mail it sends is caught at `http://127.0.0.1:8025`. To remove all of it: `docker compose -p tableurdb-demo down --volumes`. More in [`docs/operations.md`](docs/operations.md#try-it-first).

## Install

For an instance people will use, the latest release:

```sh
curl -fsSL https://github.com/tableurdb/tableurdb/releases/latest/download/tableurdb.tar.gz | tar -xz
cd tableurdb/docker
install -m 600 .env.example .env
```

Fill in five lines of `.env`, then `docker compose up -d`. What those lines are, the first account, your own certificate, backups, and an upgrade: [`docs/operations.md`](docs/operations.md#install).

Without Docker, [Podman](docs/operations.md#with-podman) runs the same files. On a Linux machine with no container engine, it runs as a systemd service built from the same release: [`docs/operations.md`](docs/operations.md#without-a-container).

## What you can do

A short tour is in [`docs/guide.md`](docs/guide.md).

- **Edit rows** in a grid. Filters, sorts, groups, and formulas run in the database that holds the rows. The functions a formula may call are in [`docs/formulas.md`](docs/formulas.md).
- **Keep every change.** A row's history says who changed what, when, through what, and why. An earlier value is put back as a new change.
- **Review, lock, and sign.** Each table has a circuit of states. TableurDB refuses a change to a sealed row.
- **Show each person their rows and fields.** The same rules hold on the grid, on an export, and on the API.
- **Ask with a form**, sent by a link: each answer is a row ([`docs/guide.md`](docs/guide.md#make-a-form)).
- **Follow figures on a dashboard**, and open the rows behind each ([`docs/guide.md`](docs/guide.md#follow-figures-on-a-dashboard)).
- **Run an automation** when a row changes, a form is submitted, a figure passes a value, or a schedule is due ([`docs/guide.md`](docs/guide.md#run-an-automation)).
- **Leave the data where it is.** TableurDB reads a database you already run, and does not change the definition of a table it finds there ([`docs/sources.md`](docs/sources.md)).
- **Call the same rows** from a REST API, or from an assistant you run ([`docs/mcp.md`](docs/mcp.md)).

## Who it is for

A team that shares data it must answer for, and that has outgrown a spreadsheet.

**Maturity.** TableurDB is at 0.x: a minor version may ask a step of an operator, which [`CHANGELOG.md`](CHANGELOG.md) says first. What 1.0 asks, and what is left of it, is in [`ROADMAP.md`](ROADMAP.md#toward-10). No third party has audited its security. Evaluate it yourself before trusting it with regulated or sensitive data. Whoever runs an instance stays responsible for their own regulatory obligations (notices to the people whose data it holds, retention, and the like): this repository ships no legal templates and claims no compliance with any regulation or standard.

## Docs

| Doc                                              | What                                                         |
| ------------------------------------------------ | ------------------------------------------------------------ |
| [`docs/guide.md`](docs/guide.md)                 | Using TableurDB: edit, review, share, import, automate       |
| [`docs/formulas.md`](docs/formulas.md)           | Functions a formula may call                                 |
| [`docs/operations.md`](docs/operations.md)       | Install, upgrade, backup, a PostgreSQL of your own           |
| [`docs/sources.md`](docs/sources.md)             | Connect a database you already run                           |
| [`docs/mcp.md`](docs/mcp.md)                     | An assistant you run, through the MCP server                 |
| [`docs/integrations/`](docs/integrations/)       | Webhooks, notifications, metrics, health, OAuth, extensions  |
| [`SECURITY.md`](SECURITY.md)                     | How to report a vulnerability, and what protects an instance |
| [`CHANGELOG.md`](CHANGELOG.md)                   | What changes for those who run or use an instance            |
| [`CONTRIBUTING.md`](CONTRIBUTING.md)             | Build, test, and propose a change                            |
| [`ARCHITECTURE.md`](ARCHITECTURE.md)             | How the pieces fit                                           |
| [`ROADMAP.md`](ROADMAP.md)                       | What works, known limits, what is next                       |
| [`OPEN_SOURCE_POLICY.md`](OPEN_SOURCE_POLICY.md) | License rules for what this tree ships                       |
| [`ACCESSIBILITY.md`](ACCESSIBILITY.md)           | Accessibility, and how to report a barrier                   |
| [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md)       | Expected behaviour in the project's spaces                   |

## License

[MIT](LICENSE). Copyright (c) 2026 Issa Sanogo.

## Trademarks

PostgreSQL, MySQL, MariaDB, Microsoft SQL Server and Excel, Oracle, Airtable, Google Sheets, and the other product and company names in this repository belong to their owners. They are used only to say what TableurDB connects to, imports from, or works with. TableurDB is not affiliated with, endorsed by, or sponsored by any of them. The engine marks shown in the app are TableurDB's own drawings ([`NOTICE.md`](NOTICE.md#trademarks)).
