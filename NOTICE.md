# TableurDB — NOTICE

TableurDB is free software licensed under the **MIT License**, an
[OSI-approved](https://opensource.org/licenses) license. See [`LICENSE`](LICENSE).

## Policy

- The TableurDB product line does **not** use paid feature locks.
- Features are either available in the open source tree or tracked publicly in
  `ROADMAP.md` as work to implement — not as commercial entitlements.
- Contributions are under the MIT License, the project's own
  ([`CONTRIBUTING.md`](CONTRIBUTING.md)).
- Do not import code that is not under an OSI-approved license compatible with
  this project’s MIT distribution.
- Prefer **100% OSI open-source** for dependencies and the official stack; avoid
  non-OSI “source available” licenses and proprietary components. Full rules:
  [`OPEN_SOURCE_POLICY.md`](OPEN_SOURCE_POLICY.md).

## Dependencies

Every npm package pnpm installs for TableurDB, what it ships and what
only builds or tests it, must state an OSI-approved license of the list in
`scripts/check-licenses.mjs`: `pnpm check` refuses one that does not. The
check reads what each package states and nothing else. The one exception,
data that a build tool reads and that is not shipped, is named in
[`OPEN_SOURCE_POLICY.md`](OPEN_SOURCE_POLICY.md).

The image holds more than those packages, each part under its own license,
which that check does not read: Node.js and the Debian packages of its
base image (`docker/Dockerfile`), and the prebuilt native libraries some
packages bring, such as `libvips` (LGPL-3.0-or-later) through `sharp`.
Each release lists what its image holds in an SPDX file per architecture
(`tableurdb-amd64.spdx.json`, `tableurdb-arm64.spdx.json`).

Three of the packages, each under the MIT License, are shipped with
changes of this project's, kept as patches in [`patches/`](patches/):
`exceljs`, `mysql2` and `unzipper`.

The whole list, with the text of each license, is written when the app is
built (`scripts/third-party-licenses.mjs`) from what was installed: every
instance serves it at `/third-party-licenses.txt`, beside TableurDB's own
license at `/license.txt`, and "About TableurDB" in the app links to both.
The main ones:

| Package                                                                                 | License    |
| --------------------------------------------------------------------------------------- | ---------- |
| `@simplewebauthn/server`, `@simplewebauthn/browser`                                     | MIT        |
| `@tanstack/react-query`, `@tanstack/react-virtual`, `@trpc/tanstack-react-query`        | MIT        |
| `react-aria-components` (dialogs, menus, tooltips, drag and drop)                       | Apache-2.0 |
| `@tanstack/react-router`, `vite`, `@vitejs/plugin-react`, `babel-plugin-react-compiler` | MIT        |
| `cmdk` (it brings `@radix-ui/react-dialog`), `sonner`                                   | MIT        |
| `kysely`, `pg`, `graphile-worker`, `@fastify/static`                                    | MIT        |
| `lucide-react`                                                                          | ISC        |
| `@fastify/multipart`, `@fastify/rate-limit`, `@fastify/compress`, `exceljs`             | MIT        |
| `sharp` (its prebuilt `libvips` binaries are LGPL-3.0-or-later)                         | Apache-2.0 |
| `mysql2`, `tedious` (client databases)                                                  | MIT        |
| `oracledb` (Oracle client databases; thin mode; Apache-2.0 elected from dual license)   | Apache-2.0 |
| `@lingui/core`, `@lingui/react`, `@codemirror/*` (formula editor)                       | MIT        |
| `@modelcontextprotocol/server`, `@modelcontextprotocol/node` (MCP server)               | Apache-2.0 |
| `hono`, `@hono/node-server` (used by the MCP server)                                    | MIT        |
| `ical.js` (calendar files)                                                              | MPL-2.0    |
| `marked` (formatted long texts)                                                         | MIT        |
| `uqr` (the code an authenticator app scans)                                             | MIT        |

`packages/core/src/query/windows-zones.ts` is generated from the Unicode
CLDR file `common/supplemental/windowsZones.xml`, under the Unicode
License v3 (SPDX `Unicode-3.0`, OSI-approved). The generated file and the
built application carry its notice, which is:

```text
UNICODE LICENSE V3

COPYRIGHT AND PERMISSION NOTICE

Copyright © 1991-2013 Unicode, Inc.

NOTICE TO USER: Carefully read the following legal agreement. BY
DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING DATA FILES, AND/OR
SOFTWARE, YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
TERMS AND CONDITIONS OF THIS AGREEMENT. IF YOU DO NOT AGREE, DO NOT
DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE THE DATA FILES OR SOFTWARE.

Permission is hereby granted, free of charge, to any person obtaining a
copy of data files and any associated documentation (the "Data Files") or
software and any associated documentation (the "Software") to deal in the
Data Files or Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, and/or sell
copies of the Data Files or Software, and to permit persons to whom the
Data Files or Software are furnished to do so, provided that either (a)
this copyright and permission notice appear with all copies of the Data
Files or Software, or (b) this copyright and permission notice appear in
associated Documentation.

THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF
THIRD PARTY RIGHTS.

IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE
BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES,
OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA
FILES OR SOFTWARE.

Except as contained in this notice, the name of a copyright holder shall
not be used in advertising or otherwise to promote the sale, use or other
dealings in these Data Files or Software without prior written
authorization of the copyright holder.
```

`apps/api/src/auth/common-passwords.ts`, the passwords a new one may not
be, is taken from SecLists' `xato-net-10-million-passwords-1000000.txt`,
Copyright (c) 2018 Daniel Miessler, under the MIT License
(OSI-approved), whose text the file and the built application carry. The
passwords themselves are the most frequent of Mark Burnett's ten million
passwords, which he released to the public domain.

## Copyright

TableurDB is Copyright (c) 2026 Issa Sanogo ([`LICENSE`](LICENSE)).
Copyright notices appearing in source files remain those of their respective
authors and contributors. Preserve them when you modify or redistribute the
software, as required by the MIT License.

## Trademarks

PostgreSQL, MySQL, MariaDB, Microsoft SQL Server and Excel, Oracle, Airtable,
Google Sheets, and the other product and company names in this repository
belong to their owners. They are used only to say what TableurDB connects to,
imports from, or works with. TableurDB is not affiliated with, endorsed by, or
sponsored by any of them. The mark shown beside each engine in the app
(`apps/web/components/admin/engine-mark.tsx`) is TableurDB's own drawing, not
the owner's logo.
