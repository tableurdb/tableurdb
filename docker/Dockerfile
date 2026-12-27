# TableurDB: the API and the web app it serves, in one image (ADR 0011).
# The build stage bundles the API and builds the app; the runtime stage
# holds the bundle, the built files, the migrations, and production
# dependencies only: no compilers, no dev tools.

# The base is pinned by digest: what is built is what was tested, and a
# moved tag cannot change it. The weekly dependency update moves the pin.
FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS base
ENV TURBO_TELEMETRY_DISABLED=1
# Node 25 and later ship without Corepack: pnpm is its release's archive
# from npm's registry, held to its SHA-256, so a build stops when what is
# served under that version is not what was tested. Nothing is installed
# around it: the archive holds pnpm whole. A new version changes the
# address and the checksum here (the archive's `sha256sum`, once the
# archive is held to the registry's `dist.integrity`) and `packageManager`
# in package.json; `pnpm check` holds the two versions together.
ADD --checksum=sha256:02bf6cec47fe28f30a224204f924175c2d8750c60e84e315a25cba57ce84da6a \
    https://registry.npmjs.org/pnpm/-/pnpm-11.28.8.tgz /tmp/pnpm.tgz
RUN mkdir /opt/pnpm \
    && tar -xzf /tmp/pnpm.tgz -C /opt/pnpm --strip-components=1 \
    && rm /tmp/pnpm.tgz \
    && chmod +x /opt/pnpm/bin/pnpm.mjs \
    && ln -s /opt/pnpm/bin/pnpm.mjs /usr/local/bin/pnpm
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json ./
COPY patches patches
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/site/package.json apps/site/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/ui/package.json packages/ui/package.json
COPY packages/tsconfig packages/tsconfig

FROM base AS build
# This system and this processor alone: pnpm-workspace.yaml asks for the
# binaries of every machine the product is developed on.
RUN pnpm install --frozen-lockfile --os current --cpu current \
      --filter @tableurdb/api... --filter @tableurdb/web...
COPY apps/api apps/api
COPY apps/web apps/web
COPY packages/db packages/db
COPY packages/core packages/core
COPY packages/ui packages/ui
# The web build writes the license and the libraries' licenses into what
# the app serves, from what is installed here.
COPY LICENSE LICENSE
COPY scripts/third-party-licenses.mjs scripts/third-party-licenses.mjs
# Which TableurDB the bundle reports (ADR 0048). Empty: the root
# package.json's version, commit not recorded. scripts/build-image.sh sets
# them from the checkout; a version that is not package.json's stops here.
ARG TABLEURDB_VERSION=""
ARG TABLEURDB_COMMIT=""
RUN pnpm --filter @tableurdb/api build && pnpm --filter @tableurdb/web build

# The bundle holds the workspace packages, so only the API's own
# dependencies are installed.
FROM base AS production-dependencies
# TypeScript comes along as a peer of two libraries that only read it for
# types or a config file written in it: nothing here runs it.
RUN pnpm install --frozen-lockfile --os current --cpu current \
      --prod --filter @tableurdb/api \
    && rm -rf node_modules/.pnpm/typescript@* \
    && find node_modules apps/api/node_modules \( -type l -name typescript \
         -o -path '*/.bin/tsc' -o -path '*/.bin/tsserver' \) -delete

# Where pg_dump comes from, for the backup service (ADR 0197): the same
# PostgreSQL as docker/compose.yml runs, which no older pg_dump reads.
FROM postgres:18-bookworm@sha256:d010eedf02d9fddccef1645e12d6ea4154b2b412606e130bc2149740613fcbc0 AS postgres

FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214
ENV NODE_ENV=production
COPY --from=postgres /usr/local/share/keyrings/postgres.gpg.asc /usr/local/share/keyrings/postgres.gpg.asc
COPY --from=postgres /etc/apt/sources.list.d/pgdg.list /etc/apt/sources.list.d/pgdg.list
# Debian's updates, which the pinned base carries only from its next
# digest: what an operator runs has the fixes Debian had published when it
# was built (its PAM, for one, had a fix the base had not). One library is
# added, PostgreSQL's client, which pg_dump calls: from the PostgreSQL
# project's own packages, since Debian's is older than pg_dump needs, and
# of pg_dump's own major. The lists go, and that source with them.
RUN apt-get update \
    && apt-get upgrade -y --no-install-recommends \
    && apt-get install -y --no-install-recommends 'libpq5=18.*' \
    && rm -rf /var/lib/apt/lists/* /etc/apt/sources.list.d/pgdg.list \
         /usr/local/share/keyrings/postgres.gpg.asc
COPY --from=postgres /usr/lib/postgresql/18/bin/pg_dump /usr/local/bin/pg_dump
# The process needs node alone. The base image's package manager, which
# nothing here runs, stays out: it would bring its own dependencies, and
# their advisories, into what an operator runs.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
WORKDIR /app/apps/api
COPY --from=production-dependencies /app/node_modules /app/node_modules
COPY --from=production-dependencies /app/apps/api/node_modules /app/apps/api/node_modules
COPY --from=build /app/apps/api/dist /app/apps/api/dist
# The API finds the app next to it, in apps/web/dist.
COPY --from=build /app/apps/web/dist /app/apps/web/dist
# The license, where someone who opens the image looks for it. The
# libraries' licenses are served with the app (`/third-party-licenses.txt`).
COPY LICENSE /app/LICENSE
# Files (attachments, exports, staged imports) go to a volume mounted here.
# The directory belongs to the runtime user, so a fresh named volume does too.
# So do the one the backup service writes to and the one the Compose files
# name in TMPDIR, and nobody else reads them.
RUN mkdir -p /data/files /data/tls /backups /scratch \
    && chown 1000:1000 /data/files /data/tls /backups /scratch \
    && chmod 700 /data/tls /backups /scratch
ENV STORAGE_PATH=/data/files
# HTTPS only (ADR 0029): the instance's own authority and certificate live
# here when the operator brings none.
ENV TLS_DIR=/data/tls
# Operator commands: `docker compose exec app tableurdb storage migrate …`.
RUN printf '#!/bin/sh\nexec node --enable-source-maps /app/apps/api/dist/cli.js "$@"\n' \
      > /usr/local/bin/tableurdb \
    && chmod 755 /usr/local/bin/tableurdb
# The image's `node` user, numeric so runAsNonRoot checks can verify it.
USER 1000:1000
EXPOSE 4000
# Asks the API on the loopback, over HTTPS, its certificate verified
# (ADR 0029). The Compose file says the same, with its own intervals.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["tableurdb", "health"]
CMD ["node", "--enable-source-maps", "dist/index.js"]

# Last, so a new date or commit only relabels the image.
ARG TABLEURDB_VERSION=""
ARG TABLEURDB_COMMIT=""
ARG TABLEURDB_CREATED=""
LABEL org.opencontainers.image.title="TableurDB" \
      org.opencontainers.image.description="Open-source spreadsheet interface on real SQL tables" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.url="https://github.com/tableurdb/tableurdb" \
      org.opencontainers.image.source="https://github.com/tableurdb/tableurdb" \
      org.opencontainers.image.documentation="https://github.com/tableurdb/tableurdb/blob/main/docs/operations.md" \
      org.opencontainers.image.version="${TABLEURDB_VERSION}" \
      org.opencontainers.image.revision="${TABLEURDB_COMMIT}" \
      org.opencontainers.image.created="${TABLEURDB_CREATED}"
