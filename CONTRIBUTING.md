# Contributing to TableurDB

Contributions are under the [MIT License](LICENSE), the project's own: by
opening a pull request you agree that your contribution is distributed
under that license. This project does not ask contributors to assign copyright.

Build and stack:
[`ARCHITECTURE.md`](ARCHITECTURE.md), [`TECH_STACK.md`](TECH_STACK.md).
Status: [`ROADMAP.md`](ROADMAP.md). Decisions: [`docs/adr/`](docs/adr/README.md).
UI / i18n: [`docs/brand.md`](docs/brand.md),
[`docs/i18n-glossary.md`](docs/i18n-glossary.md),
[`docs/weblate.md`](docs/weblate.md). Conduct:
[`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md). Accessibility:
[`ACCESSIBILITY.md`](ACCESSIBILITY.md).

## Hard rule — OSI only

Use OSI-approved open source only. Do **not** add SSPL, BSL, SUL, Fair Source,
Commons Clause, Elastic License, proprietary EULAs, or unclear licenses, and do
not require proprietary desktop runtimes for `docker/`. OSI **clients** may talk
to proprietary systems the operator already runs (SQL Server); we never
redistribute those servers. Full policy:
[`OPEN_SOURCE_POLICY.md`](OPEN_SOURCE_POLICY.md).

## Where to change what

| Path            | Owns                                                                 | Typical work                     |
| --------------- | -------------------------------------------------------------------- | -------------------------------- |
| `apps/web`      | Vite SPA: grid, views, record panel, forms, settings, admin          | UI, routes, grid behaviour       |
| `apps/site`     | Public site at tableurdb.github.io: pages in English and French      | A page of the site, its pictures |
| `apps/api`      | Fastify: tRPC, REST `/api/v1`, MCP `/mcp`, WebSocket, files, workers | HTTP, auth, jobs, sources        |
| `packages/core` | Field types, bound SQL, formulas, filters, RBAC, Zod, error codes    | Read/write SQL, schemas, errors  |
| `packages/db`   | Kysely client, SQL migrations, generated types                       | New migration, regenerate types  |
| `packages/ui`   | Tailwind tokens, React Aria components                               | Shared controls and overlays     |
| `docker/`       | Official install path                                                | Compose, image, operations       |

**Open first**

- tRPC root: `apps/api/src/trpc/router.ts`; access checks: `apps/api/src/trpc/guard.ts`
- Session actor: `apps/api/src/trpc/init.ts` (`requireUser`)
- Row writes, for every transport: `apps/api/src/services/rows.ts`
- Row reads: `packages/core/src/query/read.ts` (`buildReadRows`)
- Zod inputs: `packages/core/src/schemas.ts`; error codes: `packages/core/src/errors.ts`
- Migrations and types: `packages/db/migrations/`, `packages/db/src/types.generated.ts`
- Grid: `apps/web/components/grid/grid-view.tsx`; cell editors: `apps/web/components/fields/cell-editor.tsx`
- Client databases: `apps/api/src/sources/`, guide [`docs/sources.md`](docs/sources.md)

**A row write**

The grid, a form, REST, MCP, an import, and an automation all write a row
the same way: `apps/api/src/services/rows.ts` checks fields, rows in
scope, and links, then writes. The database records the change in the
audit trail in the same transaction. The write then queues the job
`row_events` in that transaction; the job hands each change to the
webhooks, notifications, and automations the table has.

**Where a bug usually lives**

| Symptom                                     | Look in                                                                               |
| ------------------------------------------- | ------------------------------------------------------------------------------------- |
| Wrong value, filter, sort, formula, rollup  | `packages/core/src/query/` (one compiler, a dialect per engine)                       |
| Refused or wrongly allowed action           | `apps/api/src/trpc/guard.ts`, `packages/core/src/rbac.ts`, `apps/api/src/data/acl.ts` |
| A write lost, doubled, or not audited       | `apps/api/src/services/rows.ts`, then the migration's audit trigger                   |
| Something wrong only on a client's database | `apps/api/src/sources/`, `packages/core/src/query/dialect*.ts`                        |
| Screen, keyboard, or screen-reader issue    | `apps/web/components/`, shared controls in `packages/ui/src/`                         |
| Text missing or untranslated                | `apps/web/locales/`, `apps/web/lib/errors.ts`, `apps/api/src/mail-i18n.ts`            |
| Background job, import, export, automation  | `apps/api/src/job-runners.ts`, `apps/api/src/automations.ts`                          |

## Install and run

Needs **Node ≥ 26**, **pnpm 11** ([`mise.toml`](mise.toml): `mise install`),
and Docker for PostgreSQL and the heavier tests.

```bash
cp docker/.env.example docker/.env   # fill POSTGRES_USER, POSTGRES_PASSWORD, POSTGRES_DB, and
                                     # AUTH_ENCRYPTION_KEY from `openssl rand -base64 32`
cp .env.example .env                 # DATABASE_URL to that database on 127.0.0.1:5432,
                                     # and the same AUTH_ENCRYPTION_KEY
cd docker && docker compose -p tableurdb-dev -f compose.yml -f compose.dev.yml up -d db mail && cd ..
pnpm install && pnpm dev             # http://localhost:3000
```

The public site is `pnpm --filter @tableurdb/site dev`. A page of it
changes in both languages at once. A fact about the product is corrected
in the guide that holds it; the site takes the guides of this tree when
it is checked, and those of the latest release when it is published. Its
own pages are published from `main`, without waiting for a release: one
that tells of what no release has yet, or links to a section a guide has
just gained, is merged after the release that brings it (ADR 0252).

The first account you create administers the instance, and takes a
token: `pnpm --filter @tableurdb/api cli install-token` prints it. To send
mail in development, set `SMTP_HOST=127.0.0.1`, `SMTP_PORT=1025` and
`SMTP_FROM=grid@example.org` in `.env`; the catcher's pages are at
`http://127.0.0.1:8025`. To try OpenID Connect and a webhook against
companions on this machine, add `compose.try.yml` (see that file). To run
the whole stack in its image, as an instance runs it:
`cd docker && docker compose up -d --build`, then https://localhost:3000.
Installing a release for other people is
[`docs/operations.md`](docs/operations.md#install).

| Command                                       | What                                                                                                                                     |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm check`                                  | format, conventions, lint, typecheck, unit tests — run before every PR                                                                   |
| `pnpm format`                                 | format the tree with Prettier                                                                                                            |
| `pnpm test`                                   | unit tests only (no Docker)                                                                                                              |
| `pnpm test:integration`                       | PostgreSQL and client engines in Testcontainers                                                                                          |
| `pnpm test:e2e`                               | Playwright journeys in Chromium, with axe accessibility checks                                                                           |
| `E2E_BROWSER=firefox pnpm test:e2e`           | the same journeys in Firefox (or `webkit`); `E2E_REPEAT_EACH=3`, each three times                                                        |
| `pnpm test:e2e:coverage`                      | the same journeys, measured: what they ran, and what their pages reported                                                                |
| `pnpm ui:shots`                               | each screen, light and dark, English and French, at 1440, 1024 and 390 px, in `ui-shots/` (`--only <id,prefix*>`)                        |
| `pnpm test:coverage`                          | the unit tests, measured: `coverage/unit/` in each package (lcov and totals)                                                             |
| `pnpm test:integration:coverage`              | the integration tests, measured: `apps/api/coverage/integration/`, and `coverage/engines/` for the client engines'                       |
| `pnpm --filter @tableurdb/core test:mutation` | the core's sources changed one mutant at a time, to find what its tests let pass (`reports/mutation/`); long; Mutation runs it each week |
| `pnpm --filter @tableurdb/web test:mutation`  | the same for the app's modules in `.ts` (its screens are the journeys'), the text of its Lingui macros left as it is                     |
| `pnpm test:samples`                           | sample databases on five engines ([`docker/lab/README.md`](docker/lab/README.md))                                                        |
| `pnpm vps:up`, `vps:run`, `vps:down`          | the stack under a small server's limits, and its load report (`scripts/vps/`)                                                            |
| `pnpm --filter @tableurdb/web i18n:extract`   | refresh the Lingui catalogs                                                                                                              |
| `pnpm --filter @tableurdb/db db:types`        | regenerate the Kysely types from `DATABASE_URL`, freshly migrated                                                                        |

A shared control of `packages/ui` is changed with its gallery open: under
`pnpm dev`, `/dev/ui` lays every control out in each of its states (rest,
hover, focus, disabled, error, read-only), with the type scale and the
theme's colours, light and dark. `pnpm ui:shots --only ui-gallery*`
captures it; a release holds neither the page nor its code.

### Third-party terms the tests accept

Two engines the connectors are tested against are not open source. Their
images are pulled from their publishers when a test or the lab starts
them, serve only to test the SQL Server and Oracle connectors, and are
never shipped with TableurDB or recommended to an operator
([`OPEN_SOURCE_POLICY.md`](OPEN_SOURCE_POLICY.md)). Starting one accepts
its publisher's license terms, in your name:

- **Microsoft SQL Server** (`mcr.microsoft.com/mssql/server`, Developer
  edition, which Microsoft licenses for non-production use). The tests
  and the lab set `ACCEPT_EULA=Y`, which confirms acceptance of
  Microsoft's
  [End-User Licensing Agreement](https://go.microsoft.com/fwlink/?LinkId=746388).
- **Oracle Database Free** (`gvenzl/oracle-free`), under Oracle's license
  terms for Oracle Database Free.

What starts them: `pnpm test:integration` and
`pnpm --filter @tableurdb/api test:integration:engines` (the suites under
`apps/api/src/sources/`), `pnpm test:samples`, and the lab's `mssql` and
`oracle` profiles ([`docker/lab/README.md`](docker/lab/README.md)). Read
those terms first. `pnpm check`, `pnpm test`, and
`pnpm --filter @tableurdb/api test:integration:app` start neither; the
engines' suites also run in CI (the job `engines`).

## Naming

Under `apps/`, `packages/`, `scripts/`, `docker/`, and `docs/`:

| Kind                      | Convention                      | Example                                                 |
| ------------------------- | ------------------------------- | ------------------------------------------------------- |
| Directories, source files | kebab-case                      | `grid-view.tsx`, `sign-in-allowlist.ts`                 |
| Names a tool imposes      | as the tool spells them         | `vite.config.ts`, `Dockerfile`, `README.md`             |
| Directory collections     | plural                          | `components/`, `migrations/`                            |
| React components          | PascalCase                      | `export function GridView` in `grid-view.tsx`           |
| Types, classes            | PascalCase nouns, no `I` prefix | `User`, not `IUser`                                     |
| Functions                 | camelCase, a verb first         | `readPage`, `isLoopback`, `roleGrants`                  |
| Variables, properties     | camelCase                       | `rowHeight`                                             |
| Module constants          | `UPPER_SNAKE_CASE`              | `MAX_READ_LIMIT`                                        |
| Unit, integration tests   | next to the module              | `read.ts` → `read.test.ts`, `audit.integration.test.ts` |
| Shared test helpers       | `*.test-helpers.ts`             | `caller.test-helpers.ts`                                |
| Browser journeys          | `apps/web/e2e/*.spec.ts`        | `editors.spec.ts`                                       |

Property names follow the data they describe (SQL rows, HTTP headers, SCIM),
so they are not checked.

## API, database, migrations

- **Contract**: Zod schemas in `packages/core`. tRPC is the app's API; REST
  `/api/v1` (OpenAPI per base) and MCP `/mcp` are the public ones.
- **New tRPC procedure**: in the router of its domain (`*-router.ts`), named
  with a verb — `list`, `get`, `create`, `update`, `delete`, or a domain verb
  (`duplicate`, `restore`, `revoke`). Existing names stay as they are.
- **New REST route**: plural resources under `/api/v1`
  (`/tables/:tableId/records`), described in the OpenAPI document.
- **Access**: guard first — `guardBase` / `guardTable` with the permission of
  the act (`rows.write`, `data.export`, `schema.manage`, …, ADR 0127); a screen
  asks the same with `grants`. The actor comes from the session, never from an
  id the client sends.
- **What a way in asks is declared where it is defined** (ADR 0134): a
  procedure is built with `asking({ asks: [...] })`, a route carries
  `declaredRoute(...)`, a socket message, a task and a kind of job have their
  line in `MESSAGE_ASKS`, `TASK_ASKS` and `JOB_ASKS`. One that asks no
  permission names its exception (`apps/api/src/access/declaration.ts`). A
  check that refuses goes through `demand` or `granted`, which the tests hold
  to the declaration; `roleGrants` itself only filters.
- **Row writes**: always `apps/api/src/services/rows.ts` (tRPC, REST, MCP,
  automations, forms). There is no second write path. A job that writes
  in batches (an import, a copy, a snapshot) uses the service's batch
  entries (`insertNativeBatch`, `updateNativeBatch`); an import into a
  client's table writes through `apps/api/src/sources/writes.ts`, as the
  service does.
- **Product SQL**: bound parameters, built in `packages/core` only.
  `packages/db` does not grow query builders.
- **Errors**: `AppError` with a snake_case code registered in
  `packages/core/src/errors.ts`; the UI translates the code in
  `apps/web/lib/errors.ts`, never the English message.
- **Catalog tables**: plural snake_case (`data_tables`, `attributions`);
  columns snake_case; `*_at` timestamps, `*_id` references. TypeScript sees
  camelCase (Kysely `CamelCasePlugin`).
- **User tables**: physical names from the catalog; system columns `id`,
  `tableurdb_status`, `tableurdb_seq`, `tableurdb_position`, `tableurdb_created_at`, `tableurdb_updated_at`,
  `tableurdb_created_by`, `tableurdb_updated_by`. They never go through the camelCase
  mapping.
- **Migrations**: a new `packages/db/migrations/NNNN_snake_case.sql` with the
  next free number. Never edit one that has been applied. Then regenerate the
  types; the integration test `db-types.integration.test.ts` fails when they
  lag. A migration that may refuse a database, for data it cannot keep, says
  so in `NNNN_snake_case.check.sql` beside it, which raises to refuse. It is
  asked before any pending migration runs, of a database as any release left
  it: an upgrade that is refused changes nothing (ADR 0106).
- **Reads**: 1 to 1,000 rows per request (`MAX_READ_LIMIT`).

## Style and checks

- **Prettier** (`.prettierrc.json`, `.editorconfig`): double quotes,
  semicolons, two spaces. `pnpm format` fixes the tree.
- **ESLint** (`eslint.config.js`): TypeScript strict type-checked, the naming
  rules above, and the React Compiler's rules in `apps/web` and `packages/ui`.
  Outside tests it refuses what runs what a value says: `eval`,
  `new Function`, `dangerouslySetInnerHTML`, and a command handed to a
  shell (`exec`, `execSync`, `shell: true`);
  `scripts/eslint-security.test.mjs` holds it to that.
- **React Compiler**: it leaves a component or a hook it cannot compile as
  written, and the build does not say so. `apps/web/lib/react-compiler-part-*.test.ts`
  compile the app as the build does and fail, with the compiler's reason,
  when a change adds one to `react-compiler-left-out.txt`. What most often
  stops it: `try … finally`, a loop or a `?.` inside a `try`, and a function
  that calls itself by its name. The list only gets shorter.
- **Screens**: what the app says goes where the reader looks (`docs/brand.md`):
  a save beside the setting (`SavedHere`), a toast only for what the page
  cannot show. `apps/web/lib/quiet-toasts.test.ts` refuses a toast that says
  only "Saved" or "Done". A page that waits draws the shape of what is
  coming (`Loading`, `Skeleton`); a spinner is for a control at work and the
  app's first load, which `apps/web/lib/loading-shapes.test.ts` holds to.
  A dialog holds one screen; longer work is a page at its own address, its
  steps numbered (`Steps`), that asks before it is left with changes not
  saved (`useLeaveGuard`, `apps/web/components/shell/leave-guard.tsx`).
  A screen offers its actions to the command palette (`useScreenActions`,
  `apps/web/components/shell/screen-actions.tsx`), only those the reader
  may run; a command's keys come from `shortcut-list.ts`, which the
  keyboard help draws. A control's hint is `Tooltip`, never a native
  `title`, which `apps/web/lib/native-titles.test.ts` holds to.
- **TypeScript**: `strict`, `noUncheckedIndexedAccess`; no `any` or `as any`.
- **Dependencies**: exact versions (`pnpm add` pins them); a release younger
  than seven days is not installed. OSI licenses only, which `pnpm check`
  verifies on every package installed.

What runs where:

| When             | What                                                                                                                                                                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `git commit`     | Prettier on staged files; commit message format                                                                                                                                                                                                                                      |
| `pnpm check`, CI | format, `scripts/check-conventions.mjs` (file names, migrations, versions, no merge's conflict marker, no character nobody sees written as itself), `scripts/check-licenses.mjs` (every dependency's license), ESLint (the scripts and the integrations included), types, unit tests |
| CI on every PR   | integration and e2e tests, translation catalogs, title, commit messages, CodeQL, dependency review                                                                                                                                                                                   |

## Messages (i18n)

The interface is written in **English** (Lingui, ADR 0041); French, German,
Spanish, and Portuguese must stay complete (ADR 0216).

- In components: `` t`Create` `` / `<Trans>` (`useLingui` from
  `@lingui/react/macro`); named placeholders; `plural` for counts. Glossary:
  [`docs/i18n-glossary.md`](docs/i18n-glossary.md).
- After changing text: `pnpm --filter @tableurdb/web i18n:extract`, then fill
  `messages.po` of each language in `apps/web/locales/`. CI fails when a
  catalog lags or a translation is missing.
- Names the server writes as data (a new table's grid, a copy) come from
  `packages/core/src/made-names.ts`, never a literal.

## From issue to pull request

1. **Pick the work**: a GitHub issue, a [`ROADMAP.md`](ROADMAP.md) item, or a
   known limit. Report bugs and ideas with the issue templates; report an
   accessibility barrier with the accessibility template
   ([`ACCESSIBILITY.md`](ACCESSIBILITY.md)); report a vulnerability privately
   ([`SECURITY.md`](SECURITY.md)), never in an issue.
2. **Reproduce first**: write the failing test (or journey) before the fix.
3. **Branch** from `main` in your fork: `fix/short-name` or `feat/short-name`.
4. **Keep it small**, inside the package that owns the job.
5. **Test**: a colocated test with one accepted and one refused case, unless
   docs only. SQL, audit, or sources → `pnpm test:integration`. A user journey →
   extend a spec in `apps/web/e2e` (one journey per flow, not per view).
6. **Text**: extract and translate (above).
7. **Check**: `pnpm check`.
8. **Commit**: Conventional Commits. Read your diff:
   no secrets, `.env` files, credentials, or personal data.
9. **Open the PR** against `main` with the template. Reviews are requested from
   [`.github/CODEOWNERS`](.github/CODEOWNERS).

### Conventional Commits

```
<type>[optional scope][optional !]: <description>
```

Types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`,
`ci`, `chore`, `revert`. Header ≤ 100 characters, imperative, no final period.
Scope: the package or area touched (`web`, `api`, `core`, `db`, `ui`,
`docker`, `deps`, `e2e`, `i18n`), or none.

```
feat(api): add SQL Server connector
fix(web): restore filter hierarchy on import
refactor(sources)!: stop reading SQLite files

BREAKING CHANGE: a SQLite source is deleted before the upgrade.
```

Husky's `commit-msg` runs `scripts/validate-conventional-commit.sh`, the
same check as CI's: CI's `Commits / commits` checks
every commit of a PR again, and the PR's title, which becomes the commit's
header when the PR is squashed onto `main`. Dependabot opens the dependency
PRs (npm, GitHub Actions, Docker) and writes its own messages.

### On GitHub

The repository's rulesets, set on GitHub rather than in this tree, protect
`main`: pull request, squash merge only, signed commits, no force-push or
deletion, and these checks from GitHub Actions (job names as GitHub reports
them): `ci-ok`, `commits`, `codeql`, `dependency-review`. `ci-ok` passes
only when every job of CI passed: `unit`, `integration`, in two parts, `engines`
(the integration suites that start a client's engine, in a job of their own),
`e2e`, in two parts (`E2E_PART=1/2`), `image`, which builds the image of every pull request and starts it
as an operator does (`scripts/smoke-image.sh`), `guards` (ShellCheck,
Hadolint, Gitleaks), `workflows` (actionlint and zizmor on every run,
`scripts/lint-workflows.sh`), and `issues`, which waits for SonarCloud's
analysis of the commit and refuses any issue open on it: one the pull
request adds, or any at all on `main` (`scripts/open-issues.mjs`). A job
added to CI joins `ci-ok`, not the ruleset. Only maintainers create, move,
or delete `v*` tags.
Workflows pin each action to a commit SHA and may use actions from GitHub and
an allowlist; a new third-party action needs a maintainer to add it. Their
jobs get the permissions they use and no more, and a checkout keeps no
token. Every pull request runs ShellCheck on the scripts, Hadolint on the
image's recipe, and Gitleaks over the whole history
(`scripts/lint-security.sh`); a value known to be made up is let through by
`.gitleaks.toml`, by its file, its rule and the value itself. A pull request runs the tests of the
packages it changes, and every test, none replayed from the cache, once it
changes a file outside the packages: the workflows, `scripts/`, `docker/`,
or the root's configuration (`scripts/ci-turbo.sh`). Trivy scans `docker/` for Dockerfile misconfig on every Security run, the
lockfile for HIGH/CRITICAL advisories on each pull request, and the image's
system and Node.js packages on `main` and daily; `scripts/node-security.mjs`
fails there, and before a release, when the image's own Node.js lacks a
security release. OpenSSF Scorecard runs on
`main` (and weekly) and publishes its results. Secrets belong in GitHub
Actions secrets or `docker/.env`, never in the tree.

What takes hours runs in `Verify` (`.github/workflows/verify.yml`): each
night on `main`, by hand (`gh workflow run verify.yml --ref main`), and on a
pull request that changes it. It runs the unit and integration suites
several times, each pass in another random order (a pass that fails is
named by its seed, which `scripts/shuffled-passes.sh` plays again), every
journey three times in a row in Chromium, WebKit, and Firefox, the journeys
measured (the artifact `e2e-coverage`), the sample databases on five
engines, the image built from nothing and started on `linux/amd64` and
`linux/arm64`, and the property-based tests with many more cases, others each
night. Its verdict is `verify-ok`. It holds back releases, not pull requests:
see below.

Each week, `mutation.yml` changes the core, the app's modules and who may one
mutant at a time, and keeps the reports of what no test noticed. It holds
back nothing.

Each night, `verify-live.yml` starts the image of `main` as an operator
does (`scripts/verify/stack.sh`), then attacks and loads it for hours:
Schemathesis fuzzes the public and administration APIs from their OpenAPI
documents, ZAP scans the web app and the APIs, testssl.sh reads its TLS, a
fixed time of load, in the smallest memory `docs/operations.md` names, is
held to `scripts/verify/load-thresholds.json`, a
filled instance is removed and restored elsewhere from each kind of backup
with nothing missing, and each of the last three releases is upgraded to it
with its data kept. Its logs print counts only, and ZAP's findings go to
code scanning: the logs of a public repository are public. Each job's script runs against a local
stack too, where it shows what it found: `scripts/verify/stack.sh up`, then
`fuzz.sh`, `zap.sh`, `tls.sh` or `load.sh` in `scripts/verify/`
(`load.sh` on a stack started with `VERIFY_MEMORY=640m`);
`upgrade.sh <version>` and `restore.sh` start stacks of their own.

## Releases

The product's version is the root `package.json`'s, in SemVer; the
workspace packages stay `0.0.0` ([ADR 0048](docs/adr/0048-versions-and-releases.md)).
Until 1.0, a release that breaks something raises the second number
(`0.2.0` → `0.3.0`), anything else the third. From 1.0 on, what may break,
when, and after what notice is in
[ADR 0200](docs/adr/0200-compatibility-and-deprecation-from-1-0.md).
`apps/api/src/public-interface.freeze.txt` lists what it covers, one fact a
line, and a test holds the code to it: a line that leaves the file is a break.

1. Start from an up-to-date `main`, with `CI` green on its last commit (it
   runs the three suites). On the image built from it, and as
   [`docs/operations.md`](docs/operations.md) says: an install from nothing,
   and an upgrade of an install of the release before, its data kept. A step the notes will ask of an operator is
   done as someone who has not read them would meet it: upgrade first.
2. Open a pull request whose one commit, `chore(release): vX.Y.Z`, sets
   `version` in the root `package.json`, dates the changelog's
   "Unreleased", and adds the release to `RELEASED` in
   `apps/api/src/data/catalog-integrity.integration.test.ts` with the
   next free migration number and the digest of the migrations it holds,
   which that test gives: from then on, every change is tried as an
   upgrade from that release's catalog, and a migration it holds cannot
   change.
3. Once it is merged, tag the commit it became on `main`:
   `git tag -a vX.Y.Z <commit>`. The tag's message is the release notes
   for operators: what was added, changed, and fixed, and first what
   breaks and what to do about it (environment variables, storage,
   PostgreSQL version).
4. Push the tag: `git push origin vX.Y.Z`. The Release workflow waits for
   `CI` on `main` to pass on that commit, and for `verify.yml` and
   `verify-live.yml` to have passed on it (the list is the matrix of its
   job `verified`). A run of theirs still going on the commit is waited
   for, up to six hours; a commit none of their runs passed on is
   refused, and the message says how to start one:
   `gh workflow run verify.yml --ref vX.Y.Z` runs it on exactly the
   tagged commit, as `--ref main` does while `main` is still that
   commit. A nightly run on `main` counts when it ran on that very
   commit. It then builds the image for
   `linux/amd64` and `linux/arm64`, each on a runner of its own, starts
   each as an operator does and scans its packages, and only then
   pushes them to `ghcr.io/tableurdb/tableurdb` under one name (version,
   minor, and `latest`) and opens a GitHub Release with the tag's notes,
   what an operator installs (`tableurdb.tar.gz`: the Compose files and
   the scripts, on this image), the demo (`tableurdb-demo.yml`), the
   digest pin (`image-pin.env`), and the packages each image holds
   (`tableurdb-amd64.spdx.json`, `tableurdb-arm64.spdx.json`). A step
   that fails publishes nothing: fix, then run the workflow again. The first time, make the
   package public in its GitHub settings: GitHub creates it private. The
   package must also let this repository write to it (its settings,
   "Manage Actions access"): refused there, the push fails and nothing
   is published.

To rehearse a release, run the Release workflow by hand on `main`
(Actions, Release, Run workflow): it does everything but publish, and asks
the same runs of the commit as a release does.

How an operator installs and runs a release:
[`docs/operations.md`](docs/operations.md#install).
