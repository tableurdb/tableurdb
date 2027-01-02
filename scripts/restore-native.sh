#!/usr/bin/env bash
# Restores a backup the instance made into an install without a container
# (docs/operations.md, "Without a container"): the database, the files and
# the certificates. As root, under the AUTH_ENCRYPTION_KEY the backup was
# made with:
#
#   /opt/tableurdb/scripts/restore-native.sh /var/lib/tableurdb-backups/tableurdb-20261108T120000Z
#
# The application keeps serving while the backup proves itself: its sums, its
# archives and its dump read to their end, room for a second copy, the dump
# restored whole into a temporary database, the migrations run on it, and the
# key in place tried on what it sealed. Then the services stop, the new data
# takes the place of the old by renaming, and they start. The old is removed
# once the application is healthy. A failure before the application has served
# the new data puts back what was there; once it has, people may have written
# in it, and nothing is undone. A run that was cut, killed or with the machine,
# is settled by the next one, by the same rule (scripts/restore-switch.sh):
# what was served is finished, and that next run restores nothing itself.
#
#   --replace-served  TableurDB has served what an earlier restore gave, and is
#                     not healthy on it, say: this backup takes the place of it,
#                     and of what was written in it since.
#
# As in a stack (ADR 0160), the dump is put back by the role that owns the
# tables, and PostgreSQL's superuser makes the extensions alone: what someone
# else made comes back as `tableurdb`'s. An encrypted backup is opened first
# (`age --decrypt --identity`), each `.age` file to the name without that
# ending, beside it: SHA256SUMS names the sealed ones.
#
# Exits 3 when the key in place does not open the backup, 4 when there is no
# room for two copies, 5 when it only settled an earlier restore, which
# TableurDB had served, 129, 130 or 143 when a signal stopped it (HUP, INT,
# TERM), 1 on any other refusal or failure. RESTORE_START_SECONDS is how long
# the application is given to say that it is healthy (120 by default).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/restore-switch.sh
. "$here/restore-switch.sh"
# shellcheck source=scripts/database-dump.sh
. "$here/database-dump.sh"

backup=""
replace_served=""
for given in "$@"; do
  case "$given" in
    --replace-served) replace_served=yes ;;
    '' | -*) backup="" && break ;;
    *)
      if [[ -n "$backup" ]]; then backup="" && break; fi
      backup="$given"
      ;;
  esac
done
if [[ -z "$backup" ]]; then
  refuse "usage: scripts/restore-native.sh <backup folder> [--replace-served]"
fi
[[ "$(id -u)" = 0 ]] || refuse "Run it as root: it stops the services and acts for three accounts."
backup="$(cd "$backup" && pwd)"
whole_number "${RESTORE_START_SECONDS:-120}" RESTORE_START_SECONDS

# Held by what this script starts too: what a run that was killed had begun
# ends before another begins.
alone "$here/restore-native.sh"

kept=/var/lib/tableurdb
# Root's own, for what this script alone reads: the lists of the dump, and the
# certificates the key is tried on.
beside=/var/lib/tableurdb-restore

for part in database.dump files_data.tar.gz tls_data.tar.gz; do
  [[ -f "$backup/$part" ]] ||
    refuse "$backup holds no $part: not a whole backup, or one still encrypted."
  grep -Eq "^[0-9a-f]{64} [ *]$part(\.age)?\$" "$backup/SHA256SUMS" ||
    refuse "SHA256SUMS does not list $part: this backup cannot be checked whole."
done
(cd "$backup" && sha256sum --check --quiet SHA256SUMS) ||
  refuse "$backup does not match its sums: it is damaged."

# PostgreSQL knows each account of this machine by its name, through its
# socket: a command is run by the account of the role it signs in as.
as_role() { # exec -T db <command…>, as the scripts of a stack say it
  shift 3
  local account=postgres
  case " $* " in *" -U tableurdb "*) account=tableurdb ;; esac
  (cd / && runuser -u "$account" -- "$@")
}
compose=(as_role)
read_dump() { cat "$backup/database.dump"; }
dump_lists="$beside/lists/dump"

# What scripts/restore-switch.sh asks of this machine.
instance_db=tableurdb
instance_owner=tableurdb
logs="journalctl -u tableurdb"
in_db() { as_role exec -T db psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres "$@"; }
as_owner() {
  local database="$1"
  shift
  as_role exec -T db psql -X -q -v ON_ERROR_STOP=1 -U tableurdb -d "$database" "$@"
}
# A service that fails and starts again is between two starts half the time.
app_runs() {
  case "$(systemctl is-active tableurdb)" in active | activating | reloading) ;; *) return 1 ;; esac
}
app_healthy() {
  app_runs && (cd / && runuser -u tableurdb_app -- /usr/local/bin/tableurdb health) >/dev/null 2>&1
}
wait_for_app() {
  local deadline=$((SECONDS + ${RESTORE_START_SECONDS:-120}))
  until app_healthy; do
    if [[ "$SECONDS" -ge "$deadline" ]]; then return 1; fi
    sleep 2
  done
}
stop_app() { systemctl stop tableurdb-backup tableurdb; }
start_app() { systemctl start tableurdb tableurdb-backup; }
start_what_ran() {
  if [[ -z "$app_ran" ]]; then return 0; fi
  if start_app && wait_for_app; then
    echo "TableurDB is running again on what it held before this restore." >&2
  else
    echo "TableurDB did not come back by itself: its data is in place, read $logs, then start it with: systemctl start tableurdb tableurdb-backup" >&2
  fi
}
# As the account whose folder it is, never as root, who would follow a link
# that account put there; in the group that reads it to back it up, and with
# the unit's own UMask.
in_folder() { # <folder> <what to do there>
  (cd / && runuser -u tableurdb_app -g tableurdb_files -- sh -ec "umask 027
cd '$1'
$2")
}
files_back() {
  local folder
  for folder in files tls; do
    if [[ ! -d "$kept/$folder" ]]; then continue; fi
    in_folder "$kept/$folder" "$FOLDER_BACK" || {
      echo "Could not put $kept/$folder back: what it held is in its .tableurdb-restore-old folder, and the database in $old_db. Run this script again to finish putting them back." >&2
      return 1
    }
  done
}
forget_old_files() {
  local folder status=0
  for folder in files tls; do
    if [[ ! -d "$kept/$folder" ]]; then continue; fi
    in_folder "$kept/$folder" "$FOLDER_FORGET" || {
      echo "Could not remove the old files of $kept/$folder: its .tableurdb-restore-old folder can go." >&2
      status=1
    }
  done
  return "$status"
}

app_ran=""
if app_runs; then app_ran=yes; fi

stage=proving
finish() {
  local status="${decided:-1}"
  trap - EXIT HUP INT TERM
  set +e
  if [[ "$stage" = "done" ]]; then status=0; fi
  rm -rf "$beside"
  case "$stage" in
    proving) leave_copy ;;
    switching) leave_switch ;;
    recovering) say_unsettled ;;
  esac
  exit "$status"
}
trap finish EXIT

settle_earlier

say "Checking $backup"
rm -rf "$beside"
mkdir -p "$beside"
chmod 711 "$beside"
install -d -o postgres -g postgres -m 755 "$beside/lists"
# The database takes about twice the dump's text with its indexes, and 256 MiB
# of write-ahead log while it loads, which may be on a disk of its own.
dump_bytes="$(read_dump | as_role exec -T db bash -c "$DUMP_SIZE" 2>/dev/null)" ||
  refuse "database.dump cannot be read to its end: this backup is damaged."
whole_number "$dump_bytes" "The size of database.dump"
data="$(in_db -At <<<"SHOW data_directory")"
need_room "$(df -Pk "$data")" "$data" $((dump_bytes / 512))
need_room "$(df -Pk "$data/pg_wal")" "$data/pg_wal" 262144
for folder in files tls; do
  listed="$(bash -c "$ARCHIVE_SIZE" <"$backup/${folder}_data.tar.gz" 2>/dev/null)" ||
    refuse "${folder}_data.tar.gz cannot be read to its end: this backup is damaged."
  # A machine where nothing was started yet has neither folder.
  place="$kept/$folder"
  if [[ ! -d "$place" ]]; then place=/var/lib; fi
  need_room_for "$(df -Pk "$place")" "$place" "$listed"
done
check_room ", then run this again"
missing="$(sort_dump postgres postgres)" ||
  refuse "database.dump's contents cannot be listed: this backup is damaged."
if [[ -n "$missing" ]]; then
  refuse "This backup's database uses an extension this PostgreSQL does not have: ${missing//$'\n'/, }. Install it, then run this again."
fi
# The role that owns the tables reads the lists the superuser wrote.
chmod -R a+rX "$beside/lists"

say "Database: the backup restored whole beside the one in service"
make_copy
restore_dump postgres tableurdb "$new_db"
left_out="$(say_left_out)"
unmark_copy

# A command of the instance on the copy, as one of its two accounts, under the
# settings that account alone reads.
on_copy() { # <account> <command…>
  local account="$1"
  shift
  (cd / && runuser -u "$account" -- env DATABASE_URL_FILE= TLS_DIR="$beside/tls" \
    DATABASE_URL="postgres://$account@/$new_db?host=/var/run/postgresql" \
    /usr/local/bin/tableurdb "$@")
}
say "Migrations: run on the copy"
on_copy tableurdb database prepare --backup-role tableurdb_backup >/dev/null ||
  refuse "This backup could not be brought to this version: the lines above say why."

say "Checking AUTH_ENCRYPTION_KEY against the backup"
install -d -o tableurdb_app -g tableurdb_files -m 700 "$beside/tls"
in_folder "$beside/tls" 'tar -xzf -' <"$backup/tls_data.tar.gz"
said="$(on_copy tableurdb_app keys status 2>&1)" || refuse_key "$said"
forget_kept_before

# As the application's unit makes them, at the first start.
for folder in "$kept" "$kept/files" "$kept/tls"; do
  if [[ ! -d "$folder" ]]; then
    install -d -o tableurdb_app -g tableurdb_files -m 2750 "$folder"
  fi
done

say "Stopping TableurDB"
stage=switching
stop_app
for folder in files tls; do
  say "The folder $kept/$folder: unpacked beside what it holds"
  # The group reads, and writes nothing, whatever the modes of the backup.
  in_folder "$kept/$folder" "$FOLDER_UNPACK
chmod -R g+rX,g-w .tableurdb-restore-new
chmod 2750 .tableurdb-restore-new" <"$backup/${folder}_data.tar.gz"
done

say "Switching to the restored data"
switch_databases
for folder in files tls; do in_folder "$kept/$folder" "$FOLDER_SWITCH"; done
let_in

say "Starting TableurDB"
start_app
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
