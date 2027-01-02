#!/usr/bin/env bash
# Starts a TableurDB image the way an operator does, from the archive a
# release carries (scripts/release-archive.sh): its certificates,
# PostgreSQL over verified TLS, the migrations. Then asks it what an
# operator would: /health, /ready, and its version, reads what a first
# start wrote, and makes a backup and restores it. A throwaway stack: its
# own project name, volumes, secrets, and port on the loopback, removed
# afterwards whatever happened.
#
#   scripts/smoke-image.sh                        # the image tableurdb:local
#   SMOKE_IMAGE=tableurdb:x scripts/smoke-image.sh  # another image
#   SMOKE_PORT=3443 scripts/smoke-image.sh        # another port
#   SMOKE_PROJECT=smoke-x scripts/smoke-image.sh  # another project name
#   SMOKE_VERSION=0.2.0 scripts/smoke-image.sh    # the version it must report
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
port="${SMOKE_PORT:-3443}"
work="$(mktemp -d)"
project="${SMOKE_PROJECT:-tableurdb-smoke-$$}"
# The stack the verification scripts start (scripts/verify/stack.sh), its
# files on the volume, and no account: what a first start leaves is read.
export VERIFY_PROJECT="$project" VERIFY_PORT="$port" VERIFY_DIR="$work/stack" \
  VERIFY_IMAGE="${SMOKE_IMAGE:-tableurdb:local}" VERIFY_S3=0 VERIFY_ACCOUNTS=0 \
  VERIFY_OVERLAY="$work/compose.smoke.yml" VERIFY_DOCKER="$work/tableurdb/docker"
"$root/scripts/release-archive.sh" "$VERIFY_IMAGE" | tar --extract --gzip --directory "$work"

# The new cluster takes its time, as on a slow disk. The image keeps a
# server on its socket alone meanwhile: TableurDB must wait for the one
# it can reach.
cat > "$work/compose.smoke.yml" <<EOF
configs:
  slow-first-start:
    content: |
      sleep 12
services:
  db:
    configs:
      - source: slow-first-start
        target: /docker-entrypoint-initdb.d/00-slow-first-start.sh
EOF

compose=("$root/scripts/verify/stack.sh" compose)

cleanup() {
  status=$?
  if [[ "$status" -ne 0 ]]; then
    echo "The image did not start as it should: what the stack said." >&2
    "${compose[@]}" ps --all >&2 || true
    "${compose[@]}" logs --no-color --tail 80 certs db app backup >&2 || true
  fi
  "$root/scripts/verify/stack.sh" down >/dev/null 2>&1 || true
  rm -rf "$work"
  exit "$status"
}
trap cleanup EXIT

"$root/scripts/verify/stack.sh" up

# TableurDB was started once: its database could be reached when it
# asked, and nothing else stopped it on the way.
restarts="$(docker inspect --format '{{.RestartCount}}' "$("${compose[@]}" ps --quiet app)")"
if [[ "$restarts" != "0" ]]; then
  echo "TableurDB was started $((restarts + 1)) times: it stopped on the way, as it does in front of a database it cannot reach yet." >&2
  exit 1
fi
curl --fail --silent --show-error --insecure "https://localhost:${port}/health"
echo
# PostgreSQL reached, the schema migrated.
curl --fail --silent --show-error --insecure "https://localhost:${port}/ready"
echo
# The license, and the licenses of the libraries the image holds, as the
# build wrote them and the app serves them (ADR 0096).
license="$(curl --fail --silent --show-error --insecure "https://localhost:${port}/license.txt")"
libraries="$(curl --fail --silent --show-error --insecure "https://localhost:${port}/third-party-licenses.txt")"
case "$license" in
  "MIT License"*) ;;
  *)
    echo "The image does not serve its license." >&2
    exit 1
    ;;
esac
case "$libraries" in
  *" packages."*) ;;
  *)
    echo "The image does not serve the licenses of its libraries." >&2
    exit 1
    ;;
esac
# TableurDB's role owns its database and is no superuser (ADR 0003).
role="$("${compose[@]}" exec -T db psql -U tableurdb -d tableurdb -tAc \
  "select rolsuper::text || ' ' || pg_get_userbyid(datdba) from pg_roles, pg_database where rolname = current_user and datname = current_database()")"
if [[ "$role" != "false tableurdb" ]]; then
  echo "TableurDB's PostgreSQL role is a superuser, or does not own its database: $role" >&2
  exit 1
fi
# Nothing is written to the image, and what comes in or goes out (an
# import, an export, a snapshot) is written whole to TMPDIR on its way: it
# must take a large file, on disk rather than in memory. Read in the last
# mount there, the one in use.
# shellcheck disable=SC2016 # run in the container, where it expands
"${compose[@]}" exec -T app sh -c '
  set -e
  if touch /written 2>/dev/null; then
    echo "The image can be written to." >&2
    exit 1
  fi
  kept="$(grep " $TMPDIR " /proc/mounts | tail -n 1)"
  case "$kept" in
    "" | *" $TMPDIR tmpfs "*)
      echo "What is on its way is kept in memory, or nowhere: $TMPDIR, $kept" >&2
      exit 1
      ;;
  esac
  dd if=/dev/zero of="$TMPDIR/large" bs=1M count=128 2>/dev/null
  rm "$TMPDIR/large"
'
# Production dependencies only: the TypeScript compiler, which two
# libraries name as a peer, is not among them, and the workers started
# without it (/ready above).
# shellcheck disable=SC2016 # run in the container, where it expands
"${compose[@]}" exec -T app sh -c '
  if [ -n "$(find /app/node_modules \( -path "*/node_modules/typescript" -o -path "*/.bin/tsc" \) -print -quit)" ]; then
    echo "The image holds the TypeScript compiler." >&2
    exit 1
  fi
'
# An automation's script runs in a process of its own, started from the
# bundle with Node's permission model (ADR 0099): the image must let it.
"${compose[@]}" exec -T app tableurdb scripts check
reported="$("${compose[@]}" exec -T app tableurdb version)"
echo "$reported"
if [[ -n "${SMOKE_VERSION:-}" ]] && ! grep -Fq "$SMOKE_VERSION" <<<"$reported"; then
  echo "The image reports another version than $SMOKE_VERSION." >&2
  exit 1
fi

# A first start leaves nothing for an operator to stop on: no warning and
# no error, in what PostgreSQL wrote or in what the instance did.
said="$("${compose[@]}" logs --no-color --no-log-prefix db 2>&1)"
if ! grep -Fq "00-slow-first-start.sh" <<<"$said"; then
  echo "The new cluster did not take its time: this start proved nothing about waiting for it." >&2
  exit 1
fi
if loud="$("$root/scripts/first-start-log.sh" <<<"$said")"; then
  echo "PostgreSQL's log of a first start holds a warning or an error:" >&2
  echo "$loud" >&2
  exit 1
fi
# Some versions of Compose begin each line with an erase sequence, even
# to a pipe: without them a line of JSON starts with its brace again.
said="$("${compose[@]}" logs --no-color --no-log-prefix certs app backup 2>&1 |
  sed $'s/\x1b\\[[0-9;]*[A-Za-z]//g')"
if loud="$(grep -E '^\{"level":(40|50|60),' <<<"$said")" ||
  loud="$(grep -v '^{' <<<"$said" | grep -iE 'warn|error|fail|fatal|deprecat')"; then
  echo "The instance's log of a first start holds a warning or an error:" >&2
  echo "$loud" >&2
  exit 1
fi

# A backup and its restore, as the guide has an operator make them
# (docs/operations.md, Backups). A table and a file made before the
# backup, and taken out after it, are there again once it is restored.
as_operator=(env ENV_FILE="$work/stack/compose.env" BACKUP_DIR="$work/backups")
options=(-p "$project" -f "$VERIFY_DOCKER/compose.yml"
  -f "$work/stack/compose.verify.yml" -f "$work/compose.smoke.yml")
ask() {
  "${compose[@]}" exec -T db psql -U tableurdb -d tableurdb -tAc "$1"
}
# TableurDB says, before it answers anyone, that it serves this database: a
# restore that was cut goes by it (scripts/restore-switch.sh), and would undo
# what people have used if it did not.
must_have_served_since() {
  if [[ "$(ask "select (value #>> '{}')::timestamptz > '$1' from instance_settings where key = 'servedSince'")" != t ]]; then
    echo "TableurDB answers, and has not written that it serves this database since $1." >&2
    exit 1
  fi
}
must_have_served_since -infinity
# The runs the instance was told of: those that made a backup, the others.
told() {
  ask "select count(*) filter (where succeeded) || ' ' || count(*) filter (where not succeeded) from backup_runs"
}
# What the stack keeps of files, reached as the scripts reach it.
in_files() {
  docker run --rm --network none --volume "${project}_files_data:/files" \
    docker.io/library/postgres:18 sh -c "$1"
}
ask "create table smoke_kept (word text); insert into smoke_kept values ('kept')" >/dev/null
in_files 'echo kept > /files/smoke-kept'
"${as_operator[@]}" "$work/tableurdb/scripts/backup.sh" "${options[@]}"
if [[ "$(told)" != "1 0" ]]; then
  echo "The instance was not told, once, of the backup just made: $(told)" >&2
  exit 1
fi
# A run that stops while a file is written, here because its encryption
# breaks, ends badly, is told once, and keeps nothing of what it wrote.
mkdir "$work/bin"
printf '#!/bin/sh\nexit 1\n' >"$work/bin/age"
chmod +x "$work/bin/age"
if PATH="$work/bin:$PATH" BACKUP_AGE_RECIPIENT=age1smoke \
  "${as_operator[@]}" "$work/tableurdb/scripts/backup.sh" "${options[@]}"; then
  echo "A backup whose files could not be written ended well." >&2
  exit 1
fi
if [[ "$(told)" != "1 1" ]]; then
  echo "The instance was not told, once, of the backup that failed: $(told)" >&2
  exit 1
fi
backup=("$work"/backups/*)
if [[ "${#backup[@]}" -ne 1 ]] || [[ ! -f "${backup[0]}/SHA256SUMS" ]]; then
  echo "The backups' folder does not hold the one backup made, and it alone: ${backup[*]}" >&2
  exit 1
fi
# Named after the stack: this one has a config, whose name the scripts
# once took for the stack's, and looked for its volumes under it.
case "$(basename "${backup[0]}")" in
  "$project"-2*) ;;
  *)
    echo "The backup is not named after the stack $project: ${backup[0]}" >&2
    exit 1
    ;;
esac
# A backup whose dump was cut before its sums were written is refused, and
# the stack goes on as it was.
damaged="$work/damaged"
cp -R "${backup[0]}" "$damaged"
dump_size="$(wc -c <"${backup[0]}/database.dump")"
head -c "$((dump_size / 2))" "${backup[0]}/database.dump" >"$damaged/database.dump"
(cd "$damaged" && sha256sum database.dump files_data.tar.gz tls_data.tar.gz >SHA256SUMS)
if "${as_operator[@]}" "$work/tableurdb/scripts/restore.sh" "$damaged" "${options[@]}"; then
  echo "A restore from a dump cut in half ended well." >&2
  exit 1
fi
if [[ "$(ask "select word from smoke_kept")" != kept ]]; then
  echo "A refused restore changed the database." >&2
  exit 1
fi
curl --fail --silent --show-error --insecure "https://localhost:${port}/ready"
echo
ask "drop table smoke_kept" >/dev/null
in_files 'rm /files/smoke-kept'
asked="$(ask "select now()")"
"${as_operator[@]}" "$work/tableurdb/scripts/restore.sh" "${backup[0]}" "${options[@]}"
# Its own mark, not the one the backup held.
must_have_served_since "$asked"
if [[ "$(ask "select word from smoke_kept")" != kept ]]; then
  echo "The restore did not bring back the rows the backup held." >&2
  exit 1
fi
if [[ "$(in_files 'cat /files/smoke-kept' 2>/dev/null)" != kept ]]; then
  echo "The restore did not bring back the files the backup held." >&2
  exit 1
fi
curl --fail --silent --show-error --insecure "https://localhost:${port}/ready"
echo

# The backup the instance makes by itself, when an administrator asks for
# one (ADR 0197): its service reads the database and the files, which it
# cannot change, and the same script restores what it wrote.
ask "update backup_service set asked_at = now()" >/dev/null
made=""
for _ in $(seq 60); do
  made="$(ask "select name from backup_runs where origin = 'person' and succeeded")"
  if [[ -n "$made" ]]; then break; fi
  sleep 1
done
if [[ -z "$made" ]]; then
  echo "The instance made no backup in the minute after it was asked for." >&2
  exit 1
fi
"${compose[@]}" cp "backup:/backups/$made" "$work/$made"
if "${compose[@]}" exec -T backup touch /source/files_data/written 2>/dev/null; then
  echo "The backup service can change the files it reads." >&2
  exit 1
fi
ask "drop table smoke_kept" >/dev/null
in_files 'rm /files/smoke-kept'
# With no option this time: the stack's files are named in its settings, as
# the guide has an operator name an overlay (docs/operations.md, Install).
cat >>"$work/stack/compose.env" <<EOF
COMPOSE_PROJECT_NAME=$project
COMPOSE_FILE=compose.yml:$work/stack/compose.verify.yml:$work/compose.smoke.yml
EOF
"${as_operator[@]}" "$work/tableurdb/scripts/restore.sh" "$work/$made"
if [[ "$(ask "select word from smoke_kept")" != kept ]] ||
  [[ "$(in_files 'cat /files/smoke-kept' 2>/dev/null)" != kept ]]; then
  echo "The restore did not bring back what the instance's own backup held." >&2
  exit 1
fi

# A stack asked for the cluster's own superuser's name, or for one its
# address cannot carry, stops before anything is created, and says what to
# choose.
"${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1
for name in TABLEURDB_DB_USER=postgres 'TABLEURDB_DB_USER=a#b' 'POSTGRES_DB=a?b'; do
  if said="$("${compose[@]}" run --rm --no-deps -e "$name" role-check 2>&1)"; then
    echo "The stack would start with $name." >&2
    exit 1
  fi
  if ! grep -Fq "Choose another name" <<<"$said"; then
    echo "The check stopped without saying what to choose: $said" >&2
    exit 1
  fi
done
"${compose[@]}" run --rm --no-deps role-check

echo "The image started, reached PostgreSQL, and answers."
