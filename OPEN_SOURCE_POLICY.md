# Open-source license policy

**Goal:** use, ship, and recommend **100% open-source** building blocks —
[OSI-approved](https://opensource.org/licenses) licenses — so that whoever
uses, changes, or redistributes TableurDB knows the terms of every part.

This is a **hard product rule**, not a slogan. It states what the project
takes in and how that is checked. It is not legal advice, and it is no
guarantee about any dependency: a license is read as its package states it.

## Rules (MUST)

1. **Product license** — TableurDB itself is **MIT** only.
2. **Default stack** — every component in the official `docker/` path MUST be
   OSI-approved (see table below).
3. **Dependencies** — libraries we vendor, bundle, or require at build/runtime
   MUST be under an OSI-approved license compatible with MIT
   distribution of this project.
4. **No source-available licenses** — do **not** add code or recommended servers
   under non-OSI “open” licenses, including (non-exhaustive):
   **SSPL**, **BSL**, **SUL**, **Fair Source**, **Commons Clause**,
   **Elastic License**, **Server Side Public License**, proprietary SDKs,
   or “free for non-commercial / evaluation only” terms.
5. **No paid feature locks** in our code — capabilities are open or on the
   public roadmap (`ROADMAP.md`).
6. **Refuse to guess** — if a license is unclear, treat it as **blocked** until
   verified against https://opensource.org/licenses.

`pnpm check` holds every package pnpm installs to rules 3 and 6: a package
that states no license, or one outside the list in
`scripts/check-licenses.mjs`, fails it.

## Allowed exception — interoperability

Connecting **to** a proprietary system the operator already runs (e.g. Microsoft
SQL Server as an external data source, reading `.xlsx` files) is allowed **only**
via an **OSI-licensed client** we ship. We do **not** redistribute proprietary
servers, drivers with non-OSI EULAs, or commercial “Pro” editions of libraries.

External sources (ADR 0006) follow this rule: `pg`, `mysql2`, and `tedious`
are MIT clients; `oracledb` is used under Apache-2.0 (dual-licensed with
UPL-1.0; we elect Apache-2.0) in thin mode only — no Oracle Instant Client
in the image. The CI and the sample database lab run SQL Server from
Microsoft's image (Developer edition) and Oracle Database Free from
`gvenzl/oracle-free` to test the connectors; those images are never shipped
or recommended as a default. Starting them accepts Microsoft's and Oracle's
license terms for them: [`CONTRIBUTING.md`](CONTRIBUTING.md#third-party-terms-the-tests-accept).

## Official default stack (OSI)

| Piece      | Choice                                                                        | License                 |
| ---------- | ----------------------------------------------------------------------------- | ----------------------- |
| App        | TableurDB                                                                     | MIT                     |
| Database   | PostgreSQL 18                                                                 | PostgreSQL License      |
| Files      | Local disk by default; any S3 optional, RustFS in `compose.s3.yml` (ADR 0010) | Apache-2.0 (RustFS)     |
| Toolchain  | mise                                                                          | MIT                     |
| Containers | Docker Engine / containerd / Podman + Compose-compatible tooling              | Apache-2.0 / MPL / etc. |

**Prefer** Docker Engine CE, Podman, or rootless containerd — not a proprietary
desktop product as a **requirement**. Documented alternatives are fine.

## Explicitly out of the default path

| Product / pattern                                                          | Why                                                                      |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Object stores and “community” editions under a non-OSI license (SSPL, BSL) | Not OSI-approved (rule 4)                                                |
| Proprietary desktop-only runtimes as the only install path                 | Not open source; an install must not depend on one                       |
| Commercial spreadsheet “Pro” libraries                                     | Proprietary                                                              |
| License servers, phone-home entitlement checks                             | Paid-lock pattern                                                        |
| Telemetry on by default                                                    | Privacy + vendor lock; SDKs must still be OSI if present, and **opt-in** |

## Known inherited debt (honest)

The optional S3 driver talks to RustFS or any S3 service with `@aws-sdk/client-s3`. It does not ship a MinIO server. Spreadsheets go through `exceljs` (MIT). Do not add SheetJS Community Edition, a MinIO client, or an error tracker's SDK: an instance tells a tracker of its failures only once an administrator adds one as a notification channel, in a plain HTTPS request that names the kind of failure and nothing else (`docs/integrations/errors.md`).

Two packages of the build tools are not under an OSI-approved license:
`caniuse-lite`, the browser support data that Babel reads through
`browserslist`, is under CC-BY-4.0, a license for data, which the OSI does
not review; `mdn-data`, the CSS data that Astro reads through `css-tree`
when the public site is built, is under CC0-1.0, a dedication of data,
which the OSI does not review either. Each is read at build time and is
in nothing TableurDB ships. `scripts/check-licenses.mjs` names them as
its exceptions.

Two older rules were based on facts that changed:

- **Redis.** It was pinned to 7.2 because 7.4 moved to RSALv2/SSPL. Redis 8 has been available under AGPLv3, an OSI license, since May 2025. The pin is moot anyway: Redis left the stack (ADR 0009). Valkey (BSD) is the only candidate if a cache ever returns.
- **MinIO.** Its server is AGPL-3.0, an OSI license: the license is not why it is out. The stack offers one optional S3 server, RustFS, the one the tests run the S3 driver against (ADR 0010).

Track removals or replacements in `ROADMAP.md` when a dep fails this policy.

## How to add a dependency or stack piece

1. Confirm the license is on the [OSI list](https://opensource.org/licenses).
2. Confirm MIT-compatible redistribution for anything we ship in our images.
3. Prefer well-known permissive (MIT, Apache-2.0, BSD) over novelty licenses.
4. Document the license next to the component (compose comment, `NOTICE.md`, or this file).
5. If unsure → **do not merge**.

## Related docs

- `NOTICE.md` — copyright / MIT notice
- `CONTRIBUTING.md` — contributor hard rules
- `ARCHITECTURE.md` — default ops path (`docker/`)
- `ROADMAP.md` — no proprietary Enterprise overlay
