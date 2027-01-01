#!/usr/bin/env bash
# Restores a backup scripts/backup.sh made into a compose stack: the
# database, the files, and the instance's TLS authority. The stack needs
# the same AUTH_ENCRYPTION_KEY as the one the backup was made with (or that
# key in AUTH_ENCRYPTION_PREVIOUS_KEYS), and the composition the backup was
# made from: a backup that holds an object store's files goes back into a
# stack that runs one (-f compose.yml -f compose.s3.yml).
#
#   scripts/restore.sh data/backups/tableurdb-20261108T120000Z
#   scripts/restore.sh <folder> -p name -f compose.yml -f compose.s3.yml
#
# With no option after the folder, the stack is the one `docker compose`
# runs in docker/: the files COMPOSE_FILE names in .env, else compose.yml.
# Options go to `docker compose` as they are, read from docker/: a Compose
# file is named as it is there, without the folder.
#
# What the stack holds is replaced only once the backup has proved itself,
# while the application keeps serving: SHA256SUMS covers every file, each
# archive and the dump read to their end, there is room for a second copy,
# the dump restores whole into a temporary database, and the key in place
# opens what the backup sealed. Then the application stops, the new data
# takes the place of the old by renaming, and the old is removed once the
# application has started healthy. A failure before the application has
# served the new data puts back what was there and starts it again; once it
# has, people may have written in it, and nothing is undone. A run that was
# cut, killed or with the machine, is settled by the next one, by the same
# rule.
#
#   --in-place          When there is no room for two copies: the same
#                       checks of the files and of the key, then the data is
#                       replaced directly. A failure then cannot be undone.
#   --keep-store-files  A backup without the object store's files, on a
#                       stack that runs one: the files it has now stay.
#
# Exits 3 when the key in place does not open the backup, 4 when there is
# no room for two copies, 129, 130 or 143 when a signal stopped it (HUP,
# INT, TERM), 1 on any other refusal or failure. Those options come before
# the folder or right after it; what follows goes to `docker compose` as it
# is. Settings come from docker/.env, or the file ENV_FILE names. A backup
# encrypted with age (BACKUP_AGE_RECIPIENT) needs BACKUP_AGE_IDENTITY, the
# path of the matching identity file. RESTORE_START_SECONDS is how long the
# application is given to start healthy (600 by default).
set -euo pipefail

# The code to end on, once this script has said which: a command that failed
# ends on a code of its own, psql on 3, which is not what 3 says here.
decided=""
trap 'exit "${decided:-1}"' EXIT
stop_on_signals() {
  trap 'decided=129; exit 129' HUP
  trap 'decided=130; exit 130' INT
  trap 'decided=143; exit 143' TERM
}
stop_on_signals

usage() {
  echo "usage: scripts/restore.sh <backup folder> [--in-place] [--keep-store-files] [compose options]" >&2
  exit 1
}
backup=""
in_place=""
keep_store=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --in-place) in_place=yes ;;
    --keep-store-files) keep_store=yes ;;
    *)
      if [[ -n "$backup" ]]; then break; fi
      case "$1" in '' | -*) usage ;; esac
      backup="$(cd "$1" && pwd)"
      ;;
  esac
  shift
done
if [[ -z "$backup" ]]; then usage; fi
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root/docker"

env_file="${ENV_FILE:-.env}"
# shellcheck source=scripts/env-file.sh
. "$root/scripts/env-file.sh"
read_env_file "$env_file" POSTGRES_USER POSTGRES_DB POSTGRES_PASSWORD \
  AUTH_ENCRYPTION_KEY POSTGRES_PASSWORD_FILE AUTH_ENCRYPTION_KEY_FILE \
  BACKUP_AGE_IDENTITY
# shellcheck source=scripts/database-dump.sh
. "$root/scripts/database-dump.sh"
# An install that keeps its secrets in files (scripts/install.sh).
# shellcheck source=scripts/secret-files.sh
. "$root/scripts/secret-files.sh"
load_secret_files "$(cd "$(dirname "$env_file")" && pwd)"
: "${POSTGRES_USER:?set POSTGRES_USER in docker/.env}"
: "${POSTGRES_DB:?set POSTGRES_DB in docker/.env}"

compose=(docker compose)
if [[ -f "$env_file" ]]; then compose+=(--env-file "$env_file"); fi
compose+=("$@")
config="$("${compose[@]}" config --format json)"
# The project's name is the composition's own `name`, at its top: a
# config, a network or a volume has a name too, further in.
project="$("${compose[@]}" config | sed -n 's/^name: *"\{0,1\}\([^"]*\)"\{0,1\} *$/\1/p' | head -n 1)"
: "${project:?could not read the compose project name}"

# The temporary database, the one it replaced until the application has
# started, and that one once it is no longer needed. While the second
# exists a switch is under way, and a later run goes by what the two say of
# it (`switch_state`).
new_db=tableurdb_restore_new
old_db=tableurdb_restore_old
spent_db=tableurdb_restore_spent
case "$POSTGRES_DB" in
  "$new_db" | "$old_db" | "$spent_db")
    echo "POSTGRES_DB may not be $POSTGRES_DB: this script keeps that name for its own use." >&2
    exit 1
    ;;
esac
maintenance=postgres
if [[ "$POSTGRES_DB" = postgres ]]; then maintenance=template1; fi
proof_volume="${project}_restore_tls"

say() { printf '== %s\n' "$*"; }
refuse() {
  echo "$1" >&2
  decided="${2:-1}"
  exit "$decided"
}

# What the environment or a container says is taken for a number only once
# it is digits: in arithmetic, bash runs what such a value holds. And with
# no zero in front, which bash reads as octal: 0600 would be 384, and 090,
# no number to it, ends the command that reads it and lets the script go on
# past it (the wait for a healthy application, the room there is).
whole_number() {
  case "${1:-}" in
    '' | *[!0-9]* | 0?*) refuse "$2 is not a number: digits, with no zero in front." ;;
  esac
}
whole_number "${RESTORE_START_SECONDS:-600}" RESTORE_START_SECONDS

suffix=""
identity="${BACKUP_AGE_IDENTITY:-}"
if [[ -f "$backup/database.dump.age" ]]; then suffix=".age"; fi

# The volumes this restore replaces, and the files the backup must hold.
volumes=(files_data tls_data)
store=""
# Asked of the composition as it is, never through a pipe: a grep that
# leaves at its first match closes the pipe under whoever still writes,
# which fails the pipeline, and a stack with a store would be restored as
# one without.
if grep -q '"rustfs_data"' <<<"$config"; then store=yes; fi
# The service that makes the instance's own backups stops and starts with
# the application: what it would make meanwhile is half of each data.
served=(app)
if grep -q '"backup_secret"' <<<"$config"; then served+=(backup); fi
if [[ -f "$backup/rustfs_data.tar.gz$suffix" ]] && [[ -z "$store" ]]; then
  refuse "This backup holds an object store's files: restore it into a stack that runs one (-f compose.yml -f compose.s3.yml)."
fi
if [[ -n "$store" ]] && [[ -z "$keep_store" ]]; then
  if [[ ! -f "$backup/rustfs_data.tar.gz$suffix" ]]; then
    refuse "This stack runs an object store and this backup holds none of its files. To restore the rest and leave the store's files as they are: --keep-store-files."
  fi
  volumes+=(rustfs_data)
fi
wanted=("database.dump$suffix")
for volume in "${volumes[@]}"; do wanted+=("${volume}.tar.gz$suffix"); done

sum_of() {
  if command -v sha256sum >/dev/null; then
    sha256sum <"$1" | cut -d' ' -f1
  else
    shasum -a 256 <"$1" | cut -d' ' -f1
  fi
}

# Compares the list with the files itself: `sha256sum --check` of macOS
# passes an empty or unreadable list, and none says what a list left out.
prove_sums() {
  local line sum name known item listed=" "
  local format='^([0-9a-fA-F]{64})[[:space:]]+[*]?([^[:space:]].*)$'
  if [[ ! -r "$backup/SHA256SUMS" ]]; then
    refuse "$backup has no readable SHA256SUMS: not a whole backup."
  fi
  while IFS= read -r line || [[ -n "$line" ]]; do
    if [[ -z "$line" ]]; then continue; fi
    if [[ ! "$line" =~ $format ]]; then
      refuse "SHA256SUMS holds a line that is not a sum: this backup cannot be checked."
    fi
    sum="$(printf '%s' "${BASH_REMATCH[1]}" | tr 'A-F' 'a-f')"
    name="${BASH_REMATCH[2]}"
    known=""
    for item in "${wanted[@]}" "rustfs_data.tar.gz$suffix"; do
      if [[ "$item" = "$name" ]]; then known=yes; fi
    done
    if [[ -z "$known" ]]; then refuse "SHA256SUMS names $name, which is no file of a backup."; fi
    if [[ ! -f "$backup/$name" ]]; then refuse "$name is in SHA256SUMS and not in the backup."; fi
    if [[ "$(sum_of "$backup/$name")" != "$sum" ]]; then
      refuse "$name does not match its sum: this file is damaged."
    fi
    listed="$listed$name "
  done <"$backup/SHA256SUMS"
  if [[ "$listed" = " " ]]; then refuse "SHA256SUMS lists nothing: this backup cannot be checked."; fi
  for item in "${wanted[@]}"; do
    case "$listed" in
      *" $item "*) ;;
      *) refuse "SHA256SUMS does not list $item: this backup cannot be checked whole." ;;
    esac
  done
}
prove_sums

if [[ -n "$suffix" ]]; then
  : "${identity:?this backup is encrypted: set BACKUP_AGE_IDENTITY to its age identity file}"
  command -v age >/dev/null || refuse "This backup is encrypted: install age (https://age-encryption.org) first."
fi
# A file of the backup, decrypted as it is read when it is encrypted.
read_back() {
  if [[ -n "$suffix" ]]; then
    age -d -i "$identity" "$1$suffix"
  else
    cat "$1"
  fi
}

read_dump() { read_back "$backup/database.dump"; }

# What is running now: what a failure has to leave running.
is_running() {
  [[ -n "$("${compose[@]}" ps -q --status running "$1" 2>/dev/null </dev/null || true)" ]]
}
# Stops services, and returns once none is listed as running. The engine can
# list a container it has just stopped as running for a moment, and `up`
# starts only what is listed as stopped: the database would stay down, and
# all that waits for it would refuse to start.
stop_services() {
  local service deadline=$((SECONDS + 30))
  "${compose[@]}" stop "$@" || return
  for service in "$@"; do
    while is_running "$service" && [[ "$SECONDS" -lt "$deadline" ]]; do sleep 0.2; done
  done
}
app_ran=""
db_ran=""
if is_running app; then app_ran=yes; fi
if is_running db; then db_ran=yes; fi

stage=proving
unchanged="Nothing was changed."
in_db() {
  "${compose[@]}" exec -T db psql -X -q -v ON_ERROR_STOP=1 -U "$db_admin" -d "$maintenance" "$@"
}
database_exists() {
  [[ "$("${compose[@]}" exec -T db psql -X -At -U "$db_admin" -d "$maintenance" \
    -c "select 1 from pg_database where datname = '$1'" </dev/null)" = 1 ]]
}
drop_database() {
  in_db --set=name="$1" >/dev/null <<'SQL'
SET client_min_messages = warning;
DROP DATABASE IF EXISTS :"name" WITH (FORCE);
SQL
}
# The containers this script runs beside the stack carry its project's name:
# one left by a run that was cut holds a volume, and may still write in it.
helper_label="tableurdb.restore=$project"
helper() {
  docker run --rm -i --network none --label "$helper_label" "$@"
}
in_volume() {
  helper -v "${project}_$1:/volume" docker.io/library/postgres:18 sh -c "$2"
}
# Those of a version before have no label: the volume the key is checked
# with names the one of them that stops a later run.
remove_helpers() {
  local id
  for id in $(docker ps -aq --filter "label=$helper_label") \
    $(docker ps -aq --filter "volume=$proof_volume"); do
    docker rm -f "$id" >/dev/null 2>&1 || true
  done
  docker volume rm -f "$proof_volume" >/dev/null 2>&1 || true
}

# Back as they were, from what the volume holds: one cut on the way comes
# here too. `.tableurdb-restore-moved` says everything old has left the root,
# so what is there now came from the backup.
# shellcheck disable=SC2016 # run in the container, where it expands
VOLUME_BACK='set -e
cd /volume
if [ -f .tableurdb-restore-moved ]; then
  find . -mindepth 1 -maxdepth 1 ! -name ".tableurdb-restore-*" -exec rm -rf -- {} +
  rm -f .tableurdb-restore-moved
fi
if [ -d .tableurdb-restore-old ]; then
  find .tableurdb-restore-old -mindepth 1 -maxdepth 1 -exec mv -t . -- {} +
  rmdir .tableurdb-restore-old
fi
if [ -f .tableurdb-restore-root ]; then
  chown "$(cut -d" " -f1 .tableurdb-restore-root)" .
  chmod "$(cut -d" " -f2 .tableurdb-restore-root)" .
  rm -f .tableurdb-restore-root
fi
rm -rf .tableurdb-restore-new'

# Whether the database has the certificate it starts with. The volume is
# looked for first: `docker run` would make the one it does not find.
has_certificate() {
  docker volume inspect "${project}_service_certs" >/dev/null 2>&1 &&
    in_volume service_certs 'test -s /volume/db/db_cert.pem' </dev/null
}

# The database alone where it can be: `certs`, run on a TLS volume caught
# midway, would issue a new authority there. On a stack that never started
# `certs` goes first: without a certificate PostgreSQL makes its cluster,
# stops before the rest of it, and no later start finishes that one.
start_database() {
  local alone=()
  if is_running db; then return 0; fi
  if has_certificate; then alone=(--no-deps); fi
  "${compose[@]}" up -d --wait ${alone[@]+"${alone[@]}"} db
}

# Whether the application runs, and says it is healthy.
app_healthy() {
  local id
  id="$("${compose[@]}" ps -q app 2>/dev/null </dev/null | head -n 1)" || return 1
  [[ -n "$id" ]] &&
    [[ "$(docker inspect -f '{{.State.Health.Status}}' "$id" 2>/dev/null)" = healthy* ]]
}

# Where a switch stands, in a word, by what the databases themselves keep:
#   none    there is no old database: it was not made, or it is over
#   begun   the files were not all in place, or are being put back: the
#           application's role may not sign in to the new database yet
#   unused  all is in place, and the application has not served it
#   used    the application serves it, or has: it writes `servedSince` among
#           the instance's settings before it answers anyone
# A version before this one left the old database open to sessions, and the
# mark as the backup held it, which says nothing. What it switched to counts
# as used once the application's role was given its rights there, the step
# before it starts: what may hold someone's work is kept.
switch_state() {
  local state
  state="$(in_db -At --set=db="$POSTGRES_DB" --set=old="$old_db" <<'SQL'
SELECT CASE
  WHEN old_open IS NULL THEN 'none'
  WHEN NOT let_in THEN 'begun'
  WHEN old_open THEN 'from before'
  ELSE 'unused' END
  FROM (SELECT
    (SELECT datallowconn FROM pg_database WHERE datname = :'old') AS old_open,
    (SELECT has_database_privilege('public', oid, 'CONNECT')
       FROM pg_database WHERE datname = :'db') AS let_in) AS kept;
SQL
  )" || return 1
  case "$state" in
    none | begun)
      echo "$state"
      return 0
      ;;
    unused | 'from before') ;;
    *) return 1 ;;
  esac
  if app_healthy; then
    echo used
    return 0
  fi
  # As the tables' owner, never as the superuser: the backup made them.
  "${compose[@]}" exec -T db psql -X -q -At -v ON_ERROR_STOP=1 \
    -U "$POSTGRES_USER" -d "$POSTGRES_DB" --set=state="$state" <<'SQL'
SELECT to_regclass('public.instance_settings') IS NOT NULL AS made \gset
\if :made
  SELECT CASE WHEN CASE :'state'
      WHEN 'from before' THEN
        (SELECT relacl IS NOT NULL FROM pg_class
          WHERE oid = 'public.instance_settings'::regclass)
      ELSE EXISTS (SELECT FROM public.instance_settings WHERE key = 'servedSince')
      END
    THEN 'used' ELSE 'unused' END;
\else
  SELECT 'unused';
\endif
SQL
}

# The same, with nothing left running that could make `unused` untrue: the
# application may have begun to serve since it was asked.
settled_state() {
  local state
  state="$(switch_state)" || return 1
  if [[ "$state" = unused ]]; then
    stop_services "${served[@]}" >/dev/null 2>&1
    state="$(switch_state)" || return 1
    if [[ "$state" = used ]]; then "${compose[@]}" up -d "${served[@]}" >/dev/null 2>&1; fi
  fi
  echo "$state"
}

# Puts back what the switch replaced. The application's role is shut out of
# the new database first: whoever starts it meanwhile, after a run cut here,
# serves nothing of what is about to go.
put_back() {
  local volume failed=""
  stop_services "${served[@]}" >/dev/null 2>&1
  if [[ -n "$store" ]]; then stop_services rustfs >/dev/null 2>&1; fi
  if ! in_db --set=db="$POSTGRES_DB" >/dev/null <<'SQL'; then
REVOKE CONNECT ON DATABASE :"db" FROM PUBLIC;
SQL
    echo "The database cannot be reached to put things back. Nothing more was changed: run this script again once it answers." >&2
    return 1
  fi
  for volume in files_data tls_data ${store:+rustfs_data}; do
    if docker volume inspect "${project}_${volume}" >/dev/null 2>&1; then
      in_volume "$volume" "$VOLUME_BACK" </dev/null || failed="$failed ${project}_${volume}"
    fi
  done
  if [[ -n "$failed" ]]; then
    echo "Could not put back the volumes:$failed. What they held is in their .tableurdb-restore-old folder, and the database in $old_db. Run this script again to finish putting them back." >&2
    return 1
  fi
  if ! in_db --set=db="$POSTGRES_DB" --set=old="$old_db" --set=new="$new_db" >/dev/null <<'SQL'; then
SET client_min_messages = warning;
DROP DATABASE IF EXISTS :"new" WITH (FORCE);
SELECT pg_terminate_backend(pid) FROM pg_stat_activity
 WHERE datname IN (:'db', :'old') AND pid <> pg_backend_pid();
BEGIN;
ALTER DATABASE :"db" RENAME TO :"new";
ALTER DATABASE :"old" WITH ALLOW_CONNECTIONS true;
ALTER DATABASE :"old" RENAME TO :"db";
COMMIT;
SQL
    echo "Could not put the database back: it is kept as $old_db. Run this script again to finish." >&2
    return 1
  fi
  drop_database "$new_db" || true
}

# What a switch or a run that was cut left in the volumes.
forget_old_files() {
  local volume status=0
  for volume in files_data tls_data ${store:+rustfs_data}; do
    if docker volume inspect "${project}_${volume}" >/dev/null 2>&1; then
      in_volume "$volume" 'cd /volume && rm -rf .tableurdb-restore-new .tableurdb-restore-old .tableurdb-restore-moved .tableurdb-restore-root' </dev/null || {
        echo "Could not remove the old files of ${project}_${volume}: its .tableurdb-restore-old folder can go." >&2
        status=1
      }
    fi
  done
  return "$status"
}

# Ends a switch whose data has been served. The old database changes name
# first: nothing is put back from then on, and its files can go.
end_switch() {
  if ! in_db --set=old="$old_db" --set=spent="$spent_db" >/dev/null <<'SQL'; then
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = :'old';
ALTER DATABASE :"old" RENAME TO :"spent";
SQL
    echo "Could not set aside the database that was replaced: it is kept as $old_db, with its files. The next restore removes them." >&2
    return 1
  fi
  forget_old_files || return 1
  drop_database "$spent_db" || {
    echo "Could not remove the old database: $spent_db can go." >&2
    return 1
  }
}

# Up to `RESTORE_START_SECONDS`, until the application says it is healthy.
# One that keeps restarting will not come up: no use waiting for it.
wait_for_app() {
  local deadline id state count first=""
  deadline=$((SECONDS + ${RESTORE_START_SECONDS:-600}))
  while [[ "$SECONDS" -lt "$deadline" ]]; do
    id="$("${compose[@]}" ps -q app 2>/dev/null | head -n 1)" || id=""
    if [[ -n "$id" ]]; then
      state="$(docker inspect -f '{{.State.Health.Status}} {{.RestartCount}}' "$id" 2>/dev/null)" || state=""
      case "$state" in healthy*) return 0 ;; esac
      count="${state##* }"
      case "$count" in
        '' | *[!0-9]*) ;;
        *)
          if [[ -z "$first" ]]; then first="$count"; fi
          if [[ $((count - first)) -ge 3 ]]; then return 1; fi
          ;;
      esac
    fi
    sleep 2
  done
  return 1
}

start_what_ran() {
  if [[ -n "$app_ran" ]]; then
    # The database takes its certificate from the authority put back.
    stop_services db >/dev/null 2>&1
    if "${compose[@]}" up -d "${served[@]}" >/dev/null 2>&1 && wait_for_app; then
      echo "TableurDB is running again on what it held before this restore." >&2
    else
      echo "TableurDB did not come back by itself: its data is in place, start it with: docker compose up -d" >&2
    fi
  elif [[ -z "$db_ran" ]]; then
    stop_services db >/dev/null 2>&1
  fi
}

finish() {
  local status="${decided:-1}" state
  trap - EXIT HUP INT TERM
  set +e
  if [[ "$stage" = "done" ]]; then status=0; fi
  remove_helpers
  if [[ -n "${db_admin:-}" ]]; then forget_dump; fi
  case "$stage" in
    proving)
      if [[ -n "${db_admin:-}" ]]; then drop_database "$new_db" >/dev/null 2>&1; fi
      if [[ -z "$db_ran" ]] && [[ -z "$app_ran" ]]; then stop_services db >/dev/null 2>&1; fi
      echo "$unchanged" >&2
      ;;
    switching)
      start_database >/dev/null 2>&1
      if ! state="$(settled_state)"; then
        echo "The database cannot be reached to say whether the restored data was served. Nothing more was changed: run this script again once it answers." >&2
      elif [[ "$state" = used ]] && RESTORE_START_SECONDS=30 wait_for_app; then
        # Cut as it started, the application may have a check to pass yet.
        end_switch
        echo "TableurDB already serves what this restore gave: it is finished, and nothing was undone." >&2
      elif [[ "$state" = used ]]; then
        echo "TableurDB has served what this restore gave, and is not healthy now. Nothing was undone, for what may have been written since: read what its services say (docker compose logs). What was there before is kept, the database as $old_db, until the next restore." >&2
      else
        echo "== Putting back what was there" >&2
        if [[ "$state" = none ]]; then
          forget_old_files
          drop_database "$new_db"
        else
          put_back || exit "$status"
        fi
        start_what_ran
        echo "This restore failed: the instance holds what it held before." >&2
      fi
      ;;
    recovering)
      echo "What the restore before this one left is not settled: run this script again to finish." >&2
      ;;
    in-place)
      echo "The restore in place failed. TableurDB is left stopped, its data partly replaced: restore a sound backup." >&2
      ;;
    in-place-whole)
      echo "The data is the backup's, whole, but TableurDB did not start on it. Read what its services say (docker compose logs), then start it with: docker compose up -d" >&2
      ;;
  esac
  exit "$status"
}
trap finish EXIT

say "Checking ${backup}"
if [[ -n "$suffix" ]]; then
  for name in "${wanted[@]}"; do
    age -d -i "$identity" "$backup/$name" >/dev/null ||
      refuse "$name does not decrypt with this identity."
  done
fi

start_database
db_admin="$("${compose[@]}" exec -T db psql -X -At -U "$POSTGRES_USER" -d "$maintenance" \
  -c "$SUPERUSER_SQL" </dev/null)"
: "${db_admin:?could not find a superuser in the database}"

# An earlier run that was cut, killed or with the machine: what it left
# running is stopped first, and its switch settled. Nobody has used what was
# not served: what was there comes back. What was served stays, with what
# was written in it since.
remove_helpers
state="$(settled_state)" ||
  refuse "The database does not say where the restore before this one stands. Run this script again once it answers."
case "$state" in
  begun | unused)
    echo "An earlier restore stopped midway, before TableurDB served what it gave: putting back what was there before it." >&2
    stage=recovering
    # The run that stopped had stopped the application for its switch.
    app_ran=yes
    put_back || exit 1
    unchanged="This restore changed nothing. The one before it, which stopped midway, was undone: the instance holds what it held before that one."
    stage=proving
    start_what_ran
    ;;
  used)
    echo "An earlier restore stopped midway, once TableurDB had served what it gave: finishing it. What was written since stays." >&2
    stage=recovering
    end_switch || exit 1
    unchanged="This restore changed nothing. The one before it, which stopped midway, is finished: the instance holds what it gave, and what was written since."
    stage=proving
    ;;
esac
# Stopped before its switch, it may have left the application stopped on
# data it never touched.
stopped_early=""
if [[ -z "$app_ran" ]] && database_exists "$new_db"; then stopped_early=yes; fi
drop_database "$new_db"
drop_database "$spent_db"
forget_old_files || exit 1
if [[ -n "$stopped_early" ]]; then
  echo "An earlier restore stopped before its switch: starting TableurDB again." >&2
  app_ran=yes
  start_what_ran
fi

# Read to their end, through gzip's own check: `tar -t` alone stops at the
# archive's last entry and does not see what comes after it.
# shellcheck disable=SC2016 # run in the container, where it expands
ARCHIVE_SIZE='set -o pipefail
gzip -dc | tar -tvf - | awk "{ bytes += \$3; entries++ } END { if (!entries) exit 1; printf \"%.0f %d\n\", bytes, entries }"'
DUMP_SIZE='set -o pipefail
pg_restore -f - | wc -c'
archive_sizes=()
for volume in "${volumes[@]}"; do
  if ! listed="$(read_back "$backup/${volume}.tar.gz" |
    helper docker.io/library/postgres:18 bash -c "$ARCHIVE_SIZE" 2>/dev/null)"; then
    refuse "${volume}.tar.gz cannot be read to its end: this backup is damaged."
  fi
  archive_sizes+=("$listed")
done
# The whole dump, every table's data included: its table of contents alone
# is at its start, and a dump cut further on would pass.
if ! dump_bytes="$(read_back "$backup/database.dump" |
  helper docker.io/library/postgres:18 bash -c "$DUMP_SIZE" 2>/dev/null)"; then
  refuse "database.dump cannot be read to its end: this backup is damaged."
fi
dump_bytes="${dump_bytes//[!0-9]/}"
missing="$(sort_dump "$db_admin" "$maintenance")" ||
  refuse "database.dump's contents cannot be listed: this backup is damaged."
if [[ -n "$missing" ]]; then
  refuse "This backup's database uses an extension this PostgreSQL does not have: ${missing//$'\n'/, }. Run one that has it, then run this again."
fi

# A volume this stack has not made yet would be made by `docker run`,
# outside Compose, which would then say so at every start.
for volume in "${volumes[@]}"; do
  if ! docker volume inspect "${project}_${volume}" >/dev/null 2>&1; then
    "${compose[@]}" up --no-start >/dev/null
    break
  fi
done

# Room for the second copy, by filesystem: the volumes usually share one.
# The database takes about twice the dump's text with its indexes, and
# 256 MiB of write-ahead log while it loads.
room_keys=()
room_free=()
room_need=()
need_room() {
  local i
  for ((i = 0; i < ${#room_keys[@]}; i++)); do
    if [[ "${room_keys[i]}" = "$1" ]]; then
      room_need[i]=$((room_need[i] + $3))
      return 0
    fi
  done
  room_keys+=("$1")
  room_free+=("$2")
  room_need+=("$3")
}
if [[ -z "$in_place" ]]; then
  # shellcheck disable=SC2046 # three words, meant to be split
  set -- $("${compose[@]}" exec -T db df -Pk /var/lib/postgresql </dev/null | awk 'NR == 2 { print $1 ":" $2, $4 }')
  whole_number "${2:-}" "The free space of the database's volume"
  need_room "$1" "$2" $((dump_bytes / 512 + 262144))
  for i in "${!volumes[@]}"; do
    # shellcheck disable=SC2046,SC2086 # four words, meant to be split
    set -- $(in_volume "${volumes[i]}" 'df -Pk /volume' </dev/null | awk 'NR == 2 { print $1 ":" $2, $4 }') ${archive_sizes[i]}
    whole_number "${2:-}" "The free space of ${volumes[i]}"
    whole_number "${3:-}" "The size of ${volumes[i]} in the backup"
    whole_number "${4:-}" "The file count of ${volumes[i]} in the backup"
    need_room "$1" "$2" $(($3 / 1024 + $4 * 4))
  done
  for i in "${!room_keys[@]}"; do
    if [[ "${room_need[i]}" -gt "${room_free[i]}" ]]; then
      refuse "Not enough room to keep what is there until the restore has succeeded: about $((room_need[i] / 1024)) MiB needed, $((room_free[i] / 1024)) MiB free on ${room_keys[i]%%:*}. Free some, or run again with --in-place, which cannot be undone if it fails." 4
    fi
  done
fi

# Whether the key in place opens what this backup sealed, on the backup's
# own database and authority: started under a key that does not, the
# instance would replace the authority it could not open.
prove_key() {
  local said address
  docker volume create "$proof_volume" >/dev/null
  read_back "$backup/tls_data.tar.gz" | helper \
    -v "$proof_volume:/tls" docker.io/library/postgres:18 sh -c 'tar -C /tls -xzf - && chown -R 1000:1000 /tls'
  address="postgres://$(url_encode "$POSTGRES_USER"):$(url_encode "${POSTGRES_PASSWORD:-}")@db:5432/$(url_encode "$new_db")"
  address="$address?sslmode=verify-full&sslrootcert=/certs/internal-authority.crt"
  # By name, from this process: an address on the command line would show
  # the password to anyone who lists the host's processes.
  if ! said="$(DATABASE_URL="$address" "${compose[@]}" run --rm --no-deps -T --label "$helper_label" \
    -e DATABASE_URL -e DATABASE_URL_FILE= -e DATABASE_PASSWORD= -e DATABASE_PASSWORD_FILE= -e TLS_DIR=/restored-tls \
    -v "$proof_volume:/restored-tls:ro" app tableurdb keys status 2>&1 </dev/null)"; then
    printf '%s\n' "$said" | tail -n 4 >&2
    case "$said" in
      *"open with no key"*)
        refuse "AUTH_ENCRYPTION_KEY does not open what this backup sealed. Set the key it was made with, or add that key to AUTH_ENCRYPTION_PREVIOUS_KEYS, then run this again." 3
        ;;
    esac
    refuse "The backup's sealed values could not be checked against AUTH_ENCRYPTION_KEY."
  fi
  docker volume rm -f "$proof_volume" >/dev/null
}

create_new_database() {
  in_db --set=name="$new_db" --set=owner="$POSTGRES_USER" >/dev/null <<'SQL'
CREATE DATABASE :"name" OWNER :"owner" TEMPLATE template0;
SQL
}

# The tables of the backup that hold a sealed value, by the name every such
# column has: few rows, and all that `keys status` reads.
SEALED_TABLES_SQL="select distinct table_name from information_schema.columns
 where table_schema = 'public' and data_type = 'bytea' and column_name like '%ciphertext'"

# Their rows alone, in a database that has no more than its tables yet: what
# ties them to rows left out, a foreign key or a trigger, comes after.
restore_sealed() {
  local names name tables=()
  names="$("${compose[@]}" exec -T db psql -X -At -v ON_ERROR_STOP=1 -U "$db_admin" \
    -d "$new_db" -c "$SEALED_TABLES_SQL" </dev/null)"
  while IFS= read -r name; do
    if [[ -n "$name" ]]; then tables+=(-t "$name"); fi
  done <<<"$names"
  if [[ ${#tables[@]} -eq 0 ]]; then return 0; fi
  from_dump "${compose[@]}" exec -T db pg_restore -U "$POSTGRES_USER" -d "$new_db" \
    -L "$dump_lists/rest" --data-only --no-owner --exit-on-error -n public "${tables[@]}"
}

if [[ -n "$in_place" ]]; then
  say "Checking AUTH_ENCRYPTION_KEY against the backup"
  create_new_database
  restore_dump "$db_admin" "$POSTGRES_USER" "$new_db" --section=pre-data
  restore_sealed
  prove_key
  drop_database "$new_db"
  say "Database: the backup's structure restored, empty, beside the one in service"
  create_new_database
  restore_dump "$db_admin" "$POSTGRES_USER" "$new_db" --schema-only
  drop_database "$new_db"
  say "Replacing in place, as asked: a failure from here cannot be undone"
  stage=in-place
  stop_services "${served[@]}"
  if [[ -n "$store" ]]; then stop_services rustfs; fi
  in_db --set=name="$POSTGRES_DB" --set=owner="$POSTGRES_USER" >/dev/null <<'SQL'
SET client_min_messages = warning;
DROP DATABASE IF EXISTS :"name" WITH (FORCE);
CREATE DATABASE :"name" OWNER :"owner" TEMPLATE template0;
SQL
  restore_dump "$db_admin" "$POSTGRES_USER" "$POSTGRES_DB"
  left_out="$(say_left_out)"
  for volume in "${volumes[@]}"; do
    say "Volume ${project}_${volume}: replaced by the backup's"
    read_back "$backup/${volume}.tar.gz" |
      in_volume "$volume" 'find /volume -mindepth 1 -delete && tar -C /volume -xzf -'
  done
  stage=in-place-whole
  stop_services db >/dev/null
  say "Starting TableurDB"
  "${compose[@]}" up -d
  wait_for_app || refuse "TableurDB did not start healthy on the restored data."
  # shellcheck disable=SC1010 # the name of the stage
  stage=done
  echo
  if [[ -n "$left_out" ]]; then printf '%s\n\n' "$left_out"; fi
  echo "Restored from $backup, in place."
  exit 0
fi

say "Database: the backup restored whole beside the one in service"
create_new_database
restore_dump "$db_admin" "$POSTGRES_USER" "$new_db"
left_out="$(say_left_out)"
# A backup is taken of an instance that serves: the mark it carries is that
# one's (`switch_state`).
"${compose[@]}" exec -T db psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$new_db" >/dev/null <<'SQL'
SELECT to_regclass('public.instance_settings') IS NOT NULL AS made \gset
\if :made
  DELETE FROM public.instance_settings WHERE key = 'servedSince';
\endif
SQL

say "Checking AUTH_ENCRYPTION_KEY against the backup"
prove_key

say "Stopping TableurDB"
stage=switching
stop_services "${served[@]}"
if [[ -n "$store" ]]; then stop_services rustfs; fi

for volume in "${volumes[@]}"; do
  say "Volume ${project}_${volume}: unpacked beside what it holds"
  read_back "$backup/${volume}.tar.gz" |
    in_volume "$volume" 'set -e; cd /volume; rm -rf .tableurdb-restore-new; mkdir .tableurdb-restore-new; tar -C .tableurdb-restore-new -xzf -'
done

say "Switching to the restored data"
# Renames take no time and need the database to themselves. Together in a
# transaction: the instance's name is never without a database. The old one
# is closed to every session, which would keep it from being removed, and
# the application's role is let in to the new one once its files are there.
switched=""
for _ in 1 2 3 4 5; do
  if in_db --set=db="$POSTGRES_DB" --set=old="$old_db" --set=new="$new_db" >/dev/null <<'SQL'; then
SELECT pg_terminate_backend(pid) FROM pg_stat_activity
 WHERE datname IN (:'db', :'new') AND pid <> pg_backend_pid();
BEGIN;
REVOKE CONNECT ON DATABASE :"new" FROM PUBLIC;
ALTER DATABASE :"db" RENAME TO :"old";
ALTER DATABASE :"old" WITH ALLOW_CONNECTIONS false;
ALTER DATABASE :"new" RENAME TO :"db";
COMMIT;
SQL
    switched=yes
    break
  fi
  sleep 2
done
if [[ -z "$switched" ]]; then refuse "The database could not be switched: something keeps it open."; fi

# The old content moves aside first, whole, then the new takes the root,
# with the owner and mode the backup gave it.
for volume in "${volumes[@]}"; do
  in_volume "$volume" 'set -e
cd /volume
stat -c "%u:%g %a" . > .tableurdb-restore-root
mkdir -p .tableurdb-restore-old
find . -mindepth 1 -maxdepth 1 ! -name ".tableurdb-restore-*" -exec mv -t .tableurdb-restore-old -- {} +
: > .tableurdb-restore-moved
find .tableurdb-restore-new -mindepth 1 -maxdepth 1 -exec mv -t . -- {} +
chown --reference=.tableurdb-restore-new .
chmod --reference=.tableurdb-restore-new .' </dev/null
done
in_db --set=db="$POSTGRES_DB" >/dev/null <<'SQL'
GRANT CONNECT ON DATABASE :"db" TO PUBLIC;
SQL

# The services' certificates come from the authority just restored: the
# database starts again with the ones `certs` issues from it, or a stack
# other than the one backed up would refuse its own database.
stop_services db >/dev/null

say "Starting TableurDB"
"${compose[@]}" up -d
wait_for_app || refuse "TableurDB did not start healthy on the restored data."

# From here the restore has succeeded: what remains is only to remove the
# old copy, and a failure at it changes nothing that matters.
trap '' HUP INT TERM
# shellcheck disable=SC1010 # the name of the stage
stage=done
end_switch || true
stop_on_signals
echo
if [[ -n "$left_out" ]]; then printf '%s\n\n' "$left_out"; fi
echo "Restored from $backup."
