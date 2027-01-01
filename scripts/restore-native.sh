#!/usr/bin/env bash
# Restores a backup the instance made into an install without a container
# (docs/operations.md, "Without a container"): the database, the files and
# the certificates. As root, under the AUTH_ENCRYPTION_KEY the backup was
# made with:
#
#   /opt/tableurdb/scripts/restore-native.sh /var/lib/tableurdb-backups/tableurdb-20261108T120000Z
#
# The application keeps serving while the backup is restored beside what it
# holds: one that cannot be put back whole changes nothing. Then the services
# stop, the new data takes the place of the old by renaming, the migrations
# run, and the services start. The old is removed once the application is
# healthy. Until it is started, a failure puts back what was there; after
# that people may have written in what was restored, and the old is kept
# beside instead, until the next restore. A run that was cut is run again.
#
# As in a stack (ADR 0160), the dump is put back by the role that owns the
# tables, and PostgreSQL's superuser makes the extensions alone: what someone
# else made comes back as `tableurdb`'s. An encrypted backup is opened first
# (`age --decrypt --identity`), each `.age` file to the name without that
# ending, beside it: SHA256SUMS names the sealed ones.
#
# RESTORE_START_SECONDS is how long the application is given to say that it
# is healthy, once the migrations have run (120 by default).
set -euo pipefail

say() { printf '== %s\n' "$*"; }
refuse() {
  echo "$1" >&2
  exit 1
}

if [[ $# -ne 1 ]] || [[ "$1" = -* ]]; then
  refuse "usage: scripts/restore-native.sh <backup folder>"
fi
[[ "$(id -u)" = 0 ]] || refuse "Run it as root: it stops the services and acts for three accounts."
backup="$(cd "$1" && pwd)"
patience="${RESTORE_START_SECONDS:-120}"
case "$patience" in '' | *[!0-9]* | 0?*) refuse "RESTORE_START_SECONDS is not a number: digits, with no zero in front." ;; esac

kept=/var/lib/tableurdb
# Root's own: the application's account holds the folder above, and could
# put a link where root is about to write.
beside=/var/lib/tableurdb-restore
new_db=tableurdb_restored
old_db=tableurdb_replaced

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
# shellcheck disable=SC2034 # read by what is sourced below
compose=(as_role)
read_dump() { cat "$backup/database.dump"; }
# shellcheck source=scripts/database-dump.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/database-dump.sh"
dump_lists="$beside/lists/dump"

ask() { # <psql options…>, the statements on its input
  as_role exec -T db psql -X -At -q -v ON_ERROR_STOP=1 -U postgres -d postgres \
    --set=new="$new_db" --set=old="$old_db" "$@"
}
drop_database() {
  ask --set=name="$1" >/dev/null <<'SQL'
SET client_min_messages = warning;
DROP DATABASE IF EXISTS :"name" WITH (FORCE);
SQL
}

# Back as it was, from wherever the switch stopped.
put_back() {
  local folder
  for folder in files tls; do
    if [[ -d "$beside/replaced/$folder" ]]; then
      rm -rf "${kept:?}/$folder" && mv -T "$beside/replaced/$folder" "$kept/$folder" || return 1
    fi
  done
  if [[ "$(ask <<<"SELECT count(*) FROM pg_database WHERE datname = :'old'")" = 1 ]]; then
    ask >/dev/null <<'SQL' || return 1
SELECT pg_terminate_backend(pid) FROM pg_stat_activity
 WHERE datname IN ('tableurdb', :'old');
BEGIN;
ALTER DATABASE tableurdb RENAME TO :"new";
ALTER DATABASE :"old" RENAME TO tableurdb;
COMMIT;
SQL
  fi
}

stage=beside
finish() {
  local status=$?
  trap - EXIT HUP INT TERM
  set +e
  case "$stage" in
    beside)
      # What an earlier restore kept stays.
      rm -rf "$beside/files" "$beside/tls" "$beside/lists"
      rmdir "$beside" 2>/dev/null
      drop_database "$new_db"
      echo "Nothing was changed." >&2
      if [[ -d "$beside/replaced" ]]; then
        echo "What an earlier restore replaced is still kept, in the database $old_db and the folder $beside/replaced." >&2
      fi
      ;;
    switching)
      if ! put_back; then
        echo "What was there could not be put back: it is in $beside/replaced, and in the database $old_db if there is one. The services are stopped." >&2
        exit 1
      fi
      drop_database "$new_db"
      rm -rf "$beside"
      systemctl start tableurdb tableurdb-backup
      echo "This restore failed: the instance holds what it held before." >&2
      ;;
    started)
      echo "What was restored is in place, and TableurDB is not healthy on it: read journalctl -u tableurdb. What was there before is kept, in the database $old_db and the folder $beside/replaced, until the next restore." >&2
      ;;
    *) exit 0 ;;
  esac
  # 129 and above are a signal's; psql's own 2 and 3 would say nothing here.
  if [[ "$status" -lt 129 ]]; then status=1; fi
  exit "$status"
}
trap finish EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

say "The database, restored beside the one in service"
# What an earlier restore kept is needed until this one is whole.
mkdir -p "$beside"
chmod 711 "$beside"
rm -rf "$beside/files" "$beside/tls" "$beside/lists"
install -d -o postgres -g postgres -m 755 "$beside/lists"
missing="$(sort_dump postgres postgres)" ||
  refuse "database.dump's contents cannot be listed: this backup is damaged."
if [[ -n "$missing" ]]; then
  refuse "This backup's database uses an extension this PostgreSQL does not have: ${missing//$'\n'/, }. Install it, then run this again."
fi
# The role that owns the tables reads the lists the superuser wrote.
chmod -R a+rX "$beside/lists"
drop_database "$new_db"
ask >/dev/null <<'SQL'
CREATE DATABASE :"new" OWNER tableurdb TEMPLATE template0;
SQL
restore_dump postgres tableurdb "$new_db"
left_out="$(say_left_out)"
rm -rf "$beside/lists"

for folder in files tls; do
  say "The folder $kept/$folder, unpacked beside what it holds"
  mkdir -m 700 "$beside/$folder"
  tar -C "$beside/$folder" -xzf "$backup/${folder}_data.tar.gz"
  chown -R tableurdb_app:tableurdb_files "$beside/$folder"
  chmod -R g+rX "$beside/$folder"
  chmod 2750 "$beside/$folder"
done

say "Switching to what was restored"
# What an earlier restore kept goes now that this one is whole.
drop_database "$old_db"
rm -rf "$beside/replaced"
mkdir -m 700 "$beside/replaced"
stage=switching
systemctl stop tableurdb-backup tableurdb
ask >/dev/null <<'SQL'
SELECT pg_terminate_backend(pid) FROM pg_stat_activity
 WHERE datname IN ('tableurdb', :'new');
BEGIN;
ALTER DATABASE tableurdb RENAME TO :"old";
ALTER DATABASE :"new" RENAME TO tableurdb;
COMMIT;
SQL
for folder in files tls; do
  mv -T "$kept/$folder" "$beside/replaced/$folder"
  mv -T "$beside/$folder" "$kept/$folder"
done

say "Starting TableurDB"
# The migrations first, apart: a backup they refuse was used by nobody.
systemctl start tableurdb-prepare
stage=started
systemctl start tableurdb tableurdb-backup
deadline=$((SECONDS + patience))
until runuser -u tableurdb_app -- /usr/local/bin/tableurdb health >/dev/null 2>&1; do
  if [[ "$SECONDS" -ge "$deadline" ]]; then exit 1; fi
  sleep 2
done
# shellcheck disable=SC1010 # the name of the stage
stage=done
drop_database "$old_db" ||
  echo "Could not remove the old database: $old_db can go." >&2
rm -rf "$beside"
echo
if [[ -n "$left_out" ]]; then printf '%s\n\n' "$left_out"; fi
echo "Restored from $backup."
