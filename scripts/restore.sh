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
# rule (scripts/restore-switch.sh): what was served is finished, and that next
# run restores nothing itself.
#
#   --in-place          When there is no room for two copies: the same
#                       checks of the files and of the key, then the data is
#                       replaced directly. A failure then cannot be undone.
#   --keep-store-files  A backup without the object store's files, on a
#                       stack that runs one: the files it has now stay.
#   --replace-served    TableurDB has served what an earlier restore gave, and
#                       is not healthy on it, say: this backup takes the place
#                       of it, and of what was written in it since.
#
# Exits 3 when the key in place does not open the backup, 4 when there is
# no room for two copies, 5 when it only settled an earlier restore, which
# TableurDB had served, 129, 130 or 143 when a signal stopped it (HUP, INT,
# TERM), 1 on any other refusal or failure. Those options come before
# the folder or right after it; what follows goes to `docker compose` as it
# is. Settings come from docker/.env, or the file ENV_FILE names. A backup
# encrypted with age (BACKUP_AGE_RECIPIENT) needs BACKUP_AGE_IDENTITY, the
# path of the matching identity file. RESTORE_START_SECONDS is how long the
# application is given to start healthy (600 by default).
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/restore-switch.sh
. "$root/scripts/restore-switch.sh"

usage() {
  echo "usage: scripts/restore.sh <backup folder> [--in-place] [--keep-store-files] [--replace-served] [compose options]" >&2
  exit 1
}
backup=""
in_place=""
keep_store=""
replace_served=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --in-place) in_place=yes ;;
    --keep-store-files) keep_store=yes ;;
    --replace-served) replace_served=yes ;;
    *)
      if [[ -n "$backup" ]]; then break; fi
      case "$1" in '' | -*) usage ;; esac
      backup="$(cd "$1" && pwd)"
      ;;
  esac
  shift
done
if [[ -z "$backup" ]]; then usage; fi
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

if [[ -f "$env_file" ]]; then alone "$env_file"; else alone "$root/scripts/restore.sh"; fi
# Held by this script alone: what a run that was killed left at work, in a
# container, is ended by the next one (`remove_helpers`), not waited for.
docker() { command docker "$@" 9<&-; }

compose=(docker compose)
if [[ -f "$env_file" ]]; then compose+=(--env-file "$env_file"); fi
compose+=("$@")
config="$("${compose[@]}" config --format json)"
# The project's name is the composition's own `name`, at its top: a
# config, a network or a volume has a name too, further in.
project="$("${compose[@]}" config | sed -n 's/^name: *"\{0,1\}\([^"]*\)"\{0,1\} *$/\1/p' | head -n 1)"
: "${project:?could not read the compose project name}"

instance_db="$POSTGRES_DB"
instance_owner="$POSTGRES_USER"
logs="docker compose logs"
case "$POSTGRES_DB" in
  "$new_db" | "$old_db" | "$spent_db")
    echo "POSTGRES_DB may not be $POSTGRES_DB: this script keeps that name for its own use." >&2
    exit 1
    ;;
esac
maintenance=postgres
if [[ "$POSTGRES_DB" = postgres ]]; then maintenance=template1; fi
proof_volume="${project}_restore_tls"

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
in_db() {
  "${compose[@]}" exec -T db psql -X -q -v ON_ERROR_STOP=1 -U "$db_admin" -d "$maintenance" "$@"
}
as_owner() {
  local database="$1"
  shift
  "${compose[@]}" exec -T db psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$database" "$@"
}
# The containers this script runs beside the stack carry its project's name:
# one left by a run that was cut holds a volume, and may still write in it.
helper_label="tableurdb.restore=$project"
helper() {
  docker run --rm -i --network none --label "$helper_label" "$@"
}
in_volume() {
  helper -v "${project}_$1:/volume" -w /volume docker.io/library/postgres:18 sh -ec "$2"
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

# What scripts/restore-switch.sh asks of the stack.
app_runs() { is_running app; }
app_healthy() {
  local id
  id="$("${compose[@]}" ps -q app 2>/dev/null </dev/null | head -n 1)" || return 1
  [[ -n "$id" ]] &&
    [[ "$(docker inspect -f '{{.State.Health.Status}}' "$id" 2>/dev/null)" = healthy* ]]
}
stop_app() { stop_services "${served[@]}"; }
start_app() { "${compose[@]}" up -d "${served[@]}"; }
files_back() {
  local volume failed=""
  if [[ -n "$store" ]]; then stop_services rustfs >/dev/null 2>&1; fi
  for volume in files_data tls_data ${store:+rustfs_data}; do
    if docker volume inspect "${project}_${volume}" >/dev/null 2>&1; then
      in_volume "$volume" "$FOLDER_BACK" </dev/null || failed="$failed ${project}_${volume}"
    fi
  done
  if [[ -n "$failed" ]]; then
    echo "Could not put back the volumes:$failed. What they held is in their .tableurdb-restore-old folder, and the database in $old_db. Run this script again to finish putting them back." >&2
    return 1
  fi
}
forget_old_files() {
  local volume status=0
  for volume in files_data tls_data ${store:+rustfs_data}; do
    if docker volume inspect "${project}_${volume}" >/dev/null 2>&1; then
      in_volume "$volume" "$FOLDER_FORGET" </dev/null || {
        echo "Could not remove the old files of ${project}_${volume}: its .tableurdb-restore-old folder can go." >&2
        status=1
      }
    fi
  done
  return "$status"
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
    if start_app >/dev/null 2>&1 && wait_for_app; then
      echo "TableurDB is running again on what it held before this restore." >&2
    else
      echo "TableurDB did not come back by itself: its data is in place, start it with: docker compose up -d" >&2
    fi
  elif [[ -z "$db_ran" ]]; then
    stop_services db >/dev/null 2>&1
  fi
}

finish() {
  local status="${decided:-1}"
  trap - EXIT HUP INT TERM
  set +e
  if [[ "$stage" = "done" ]]; then status=0; fi
  remove_helpers
  if [[ -n "${db_admin:-}" ]]; then forget_dump; fi
  case "$stage" in
    proving)
      if [[ -n "${db_admin:-}" ]]; then leave_copy; else echo "$unchanged" >&2; fi
      if [[ -z "$db_ran" ]] && [[ -z "$app_ran" ]]; then stop_services db >/dev/null 2>&1; fi
      ;;
    switching)
      start_database >/dev/null 2>&1
      leave_switch
      ;;
    recovering)
      say_unsettled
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

remove_helpers
settle_earlier

archive_sizes=()
for volume in "${volumes[@]}"; do
  if ! listed="$(read_back "$backup/${volume}.tar.gz" |
    helper docker.io/library/postgres:18 bash -c "$ARCHIVE_SIZE" 2>/dev/null)"; then
    refuse "${volume}.tar.gz cannot be read to its end: this backup is damaged."
  fi
  archive_sizes+=("$listed")
done
if ! dump_bytes="$(read_back "$backup/database.dump" |
  helper docker.io/library/postgres:18 bash -c "$DUMP_SIZE" 2>/dev/null)"; then
  refuse "database.dump cannot be read to its end: this backup is damaged."
fi
dump_bytes="${dump_bytes//[!0-9]/}"
whole_number "$dump_bytes" "The size of database.dump"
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

# The database takes about twice the dump's text with its indexes, and
# 256 MiB of write-ahead log while it loads.
if [[ -z "$in_place" ]]; then
  need_room "$("${compose[@]}" exec -T db df -Pk /var/lib/postgresql </dev/null)" \
    "the database's volume" $((dump_bytes / 512 + 262144))
  for i in "${!volumes[@]}"; do
    need_room_for "$(in_volume "${volumes[i]}" 'df -Pk /volume' </dev/null)" \
      "${volumes[i]}" "${archive_sizes[i]}"
  done
  check_room ", or run again with --in-place, which cannot be undone if it fails"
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
    refuse_key "$said"
  fi
  docker volume rm -f "$proof_volume" >/dev/null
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
  make_copy
  restore_dump "$db_admin" "$POSTGRES_USER" "$new_db" --section=pre-data
  restore_sealed
  prove_key
  drop_database "$new_db"
  say "Database: the backup's structure restored, empty, beside the one in service"
  make_copy
  restore_dump "$db_admin" "$POSTGRES_USER" "$new_db" --schema-only
  drop_database "$new_db"
  forget_kept_before
  say "Replacing in place, as asked: a failure from here cannot be undone"
  stage=in-place
  stop_app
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
make_copy
restore_dump "$db_admin" "$POSTGRES_USER" "$new_db"
left_out="$(say_left_out)"
unmark_copy

say "Checking AUTH_ENCRYPTION_KEY against the backup"
prove_key
forget_kept_before

say "Stopping TableurDB"
stage=switching
stop_app
if [[ -n "$store" ]]; then stop_services rustfs; fi

for volume in "${volumes[@]}"; do
  say "Volume ${project}_${volume}: unpacked beside what it holds"
  read_back "$backup/${volume}.tar.gz" |
    in_volume "$volume" "$FOLDER_UNPACK"
done

say "Switching to the restored data"
switch_databases
for volume in "${volumes[@]}"; do in_volume "$volume" "$FOLDER_SWITCH" </dev/null; done
let_in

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
