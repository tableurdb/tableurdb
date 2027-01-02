#!/usr/bin/env bash
# Installs TableurDB on this machine without a container, by the very
# commands of the guide (docs/operations.md, "Without a container"), then
# asks it what an operator would: that it serves, as an account that owns
# no table and can write nowhere but in its folders; a first account, a
# table, an image; the update, a backup and its restore, with what someone
# else added to the database.
#
# It makes three system accounts, a database, /opt/tableurdb, /etc/tableurdb
# and three units, and removes none of them: for a machine made for
# it and thrown away, as CI's. It runs as root, with PostgreSQL started,
# and Node.js and pnpm where root and systemd find them, and refuses unless
# it is told so:
#
#   sudo env "PATH=$PATH" SMOKE_NATIVE=this-machine scripts/smoke-native.sh
#
# SMOKE_UNPROTECTED=1 leaves out what is read inside the service's own view
# of the files, on a machine whose settings switch systemd's protections
# off (a container that runs systemd).
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
guide="$root/docs/operations.md"
url="https://localhost:4000"

die() {
  echo "$1" >&2
  exit 1
}
if [[ "${SMOKE_NATIVE:-}" != "this-machine" ]]; then
  echo "This installs TableurDB on the machine it runs on and removes nothing: SMOKE_NATIVE=this-machine says that it may." >&2
  exit 2
fi
[[ "$(id -u)" == "0" ]] || die "Run it as root."
# A folder every account may stand in: the checkout may be someone's own.
cd /
for taken in /opt/tableurdb /etc/tableurdb /etc/systemd/system/tableurdb.service /etc/systemd/system/tableurdb-backup.service; do
  [[ ! -e "$taken" ]] || die "$taken is there already: this machine holds a TableurDB."
done

# The nth block of commands of the guide's section, as it is written.
block() {
  awk -v want="$1" '
    /^### Without a container$/ { inside = 1; next }
    inside && /^### / { exit }
    inside && /^```sh$/ { n += 1; show = (n == want); next }
    inside && /^```$/ { show = 0; next }
    show { print }' "$guide"
}
# A block is played only as the one this script takes it for.
play() { # number, its first words, [a sed program]
  local text
  text="$(block "$1")"
  [[ "$text" == "$2"* ]] || die "The guide's block $1 no longer starts with: $2"
  if [[ -n "${3:-}" ]]; then text="$(sed -e "$3" <<<"$text")"; fi
  echo "== the guide's block $1"
  bash -euo pipefail -c "$text"
}

# PostgreSQL's own unit, by the name its packages give it.
postgresql="$(systemctl list-units --type=service --state=active --plain --no-legend 'postgresql*' |
  awk '$1 != "postgresql.service" { unit = $1 } END { print unit }')"
postgresql="${postgresql:-postgresql.service}"

said=""
failed() {
  status=$?
  if [[ "$status" -ne 0 ]]; then
    echo "TableurDB did not install or run as it should: what its units said." >&2
    systemctl status tableurdb-prepare tableurdb tableurdb-backup --no-pager --lines 0 >&2 || true
    journalctl -u tableurdb-prepare -u tableurdb -u tableurdb-backup --no-pager --output cat --lines 80 >&2 || true
  fi
  exit "$status"
}
trap failed EXIT

ready() {
  local authority=/var/lib/tableurdb/tls/authority.crt
  for _ in $(seq 1 60); do
    if [[ -f "$authority" ]] &&
      curl --fail --silent --cacert "$authority" "$url/ready" >/dev/null; then
      return 0
    fi
    sleep 1
  done
  die "TableurDB did not answer in a minute."
}
ask() { runuser -u postgres -- psql --dbname tableurdb --tuples-only --no-align --command "$1"; }
# What a step of the account printed is given back to the steps after it,
# and its password is this trial's: neither is written to a file.
use() { NODE_EXTRA_CA_CERTS=/var/lib/tableurdb/tls/authority.crt VERIFY_URL="$url" \
  NATIVE_STATE="${state:-}" NATIVE_PASSWORD="$password" \
  node "$root/scripts/verify/native-use.mjs" "$@"; }

# The sources are this checkout's, whoever owns it, in place of the
# release's: a clone, so that nothing uncommitted is built.
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0='*'

play 1 "groupadd --system tableurdb_files"
# As a hardened machine's root pastes it, whose new files are its own.
umask 077
play 2 $'(\n  set -e\n  umask 022\n  git clone https://github.com/tableurdb/tableurdb.git /opt/tableurdb' \
  "s|^  git clone https://github.com/tableurdb/tableurdb.git /opt/tableurdb\$|  git clone --quiet --no-hardlinks '$root' /opt/tableurdb|; /^  git checkout /d"
sed -i "s|^AUTH_ENCRYPTION_KEY=.*|AUTH_ENCRYPTION_KEY=$(openssl rand -base64 32)|" /etc/tableurdb/env
play 3 "systemctl daemon-reload" >/dev/null
ready

# It serves, and says which version it is.
curl --fail --silent --show-error --cacert /var/lib/tableurdb/tls/authority.crt "$url/health"
echo
version="$(sed -n 's/^  "version": *"\([^"]*\)".*/\1/p' "$root/package.json" | head -n 1)"
reported="$(runuser -u tableurdb_app -- /usr/local/bin/tableurdb version)"
echo "$reported"
grep -Fq "TableurDB $version (commit $(git -C /opt/tableurdb rev-parse --short=12 HEAD)," <<<"$reported" ||
  die "It reports another version or commit than the checkout's."

# The application's account owns no table, and neither account reads the
# other's settings; a command run as anyone else is refused.
pid="$(systemctl show tableurdb --property MainPID --value)"
[[ "$(awk '$1 == "Uid:" { print $3 }' "/proc/$pid/status")" == "$(id -u tableurdb_app)" ]] ||
  die "The server does not run as tableurdb_app."
owners="$(ask "select string_agg(distinct tableowner, ',') from pg_tables where schemaname = 'public'")"
[[ "$owners" == "tableurdb" ]] || die "The tables are not all the owner's: $owners"
[[ "$(ask "select rolsuper or rolcreatedb or rolcreaterole from pg_roles where rolname = 'tableurdb_app'")" == "f" ]] ||
  die "The application's role holds more than its own sign-in."
if runuser -u tableurdb -- cat /etc/tableurdb/env >/dev/null 2>&1 ||
  runuser -u tableurdb_app -- cat /etc/tableurdb/owner.env >/dev/null 2>&1 ||
  runuser -u tableurdb_app -- cat /etc/tableurdb/backup.env >/dev/null 2>&1 ||
  runuser -u tableurdb_backup -- cat /etc/tableurdb/owner.env >/dev/null 2>&1 ||
  runuser -u tableurdb_backup -- cat /etc/tableurdb/env >/dev/null 2>&1; then
  die "An account reads another's settings."
fi
backup_pid="$(systemctl show tableurdb-backup --property MainPID --value)"
[[ "$(awk '$1 == "Uid:" { print $3 }' "/proc/$backup_pid/status")" == "$(id -u tableurdb_backup)" ]] ||
  die "The backup service does not run as tableurdb_backup."
if runuser -u tableurdb_app -- ls /var/lib/tableurdb-backups >/dev/null 2>&1 ||
  runuser -u tableurdb_app -- mv /var/lib/tableurdb-backups /var/lib/tableurdb/moved >/dev/null 2>&1; then
  die "The application reads or moves the folder backups are kept in."
fi
if /usr/local/bin/tableurdb version >/dev/null 2>&1; then die "A command ran as root."; fi
runuser -u tableurdb -- /usr/local/bin/tableurdb database indexes >/dev/null
# Typed where root's session opens, a folder the account may not read.
(cd "$(mktemp -d)" && runuser -u tableurdb_app -- /usr/local/bin/tableurdb version) >/dev/null ||
  die "A command stops in a folder its account may not read."

# The process holds no privilege, and its system calls are filtered.
status="$(cat "/proc/$pid/status")"
for line in 'NoNewPrivs:[[:space:]]*1$' 'CapEff:[[:space:]]*0000000000000000$' \
  'CapBnd:[[:space:]]*0000000000000000$' 'Seccomp:[[:space:]]*2$'; do
  grep -Eq "^$line" <<<"$status" || die "The server's process is not held: $line"
done
# What is on its way is kept on a disk, not in memory.
[[ "$(findmnt --noheadings --output FSTYPE --target /var/cache/tableurdb)" != "tmpfs" ]] ||
  die "What is on its way is kept in memory."
if [[ "${SMOKE_UNPROTECTED:-}" != "1" ]]; then
  # As the service sees the files: nothing written but in its folders, no
  # home, a /tmp of its own.
  inside() { nsenter --target "$pid" --mount -- "$@"; }
  touch /tmp/smoke-native-seen
  for place in /etc/written /opt/tableurdb/written /usr/written; do
    if inside touch "$place" 2>/dev/null; then
      inside rm -f "$place"
      die "The service can write $place."
    fi
  done
  inside sh -c 'touch /var/lib/tableurdb/files/.written && rm /var/lib/tableurdb/files/.written' ||
    die "The service cannot write its own folder."
  [[ -z "$(inside ls -A /home 2>/dev/null)" ]] || die "The service sees /home."
  if inside test -e /tmp/smoke-native-seen; then die "The service shares the machine's /tmp."; fi
  rm -f /tmp/smoke-native-seen
fi

# An automation's script runs in a process of its own (ADR 0099).
runuser -u tableurdb_app -- /usr/local/bin/tableurdb scripts check

# A first start leaves nothing to stop on: no warning, no error.
said="$(journalctl -u tableurdb-prepare -u tableurdb -u tableurdb-backup --no-pager --output cat)"
if loud="$(grep -E '^\{"level":(40|50|60),' <<<"$said")" ||
  loud="$(grep -v '^{' <<<"$said" | grep -iE 'warn|error|fail|fatal|deprecat')"; then
  echo "The log of a first start holds a warning or an error:" >&2
  echo "$loud" >&2
  exit 1
fi

# The first account, a table, two rows, and an image the server read and
# made smaller with its native library.
password="$(openssl rand -hex 24)"
token="$(runuser -u tableurdb_app -- /usr/local/bin/tableurdb install-token | head -n 1)"
state="$(use first "$token")"
[[ "$(ask "select width || 'x' || height || ' ' || (thumb_key is not null) from attachments")" == "1x1 true" ]] ||
  die "The image was not read, or its thumbnail not made."

# A start that comes before PostgreSQL's: waited for, and no one starts it
# again.
systemctl stop tableurdb tableurdb-backup
systemctl stop "$postgresql"
systemctl start --no-block tableurdb tableurdb-backup
sleep 5
[[ "$(systemctl is-active tableurdb-prepare)" == "activating" ]] ||
  die "The start did not wait for PostgreSQL."
systemctl start "$postgresql"
ready

# The update, at the same version: stopped, built, checked, started.
play 4 $'(\n  set -e\n  umask 022\n  cd /opt/tableurdb' '/^  git fetch /d; /^  git checkout /d'
ready
[[ "$(use rows | sort | tr '\n' ' ')" == "Alpha Bravo " ]] || die "The rows were not kept by the update."

# A backup, a row written after it, and the restore: the instance is as
# the backup was, and was told of the backup once.
backup="$(block 5)"
restore="$(block 6)"
[[ "$backup" == "# Administration"* && "$restore" == "/opt/tableurdb/scripts/restore-native.sh /var/lib/tableurdb-backups/"* ]] ||
  die "The guide's backup and restore are no longer its blocks 5 and 6."
told() { ask "select count(*) filter (where succeeded) || ' ' || count(*) from backup_runs"; }
heard() {
  local _
  for _ in $(seq 1 60); do
    [[ "$(ask "select seen_at is not null from backup_service")" == "t" ]] && return 0
    sleep 1
  done
  die "The backup service was not heard."
}
kept() {
  local name
  for _ in $(seq 1 90); do
    name="$(find /var/lib/tableurdb-backups -mindepth 1 -maxdepth 1 -type d ! -name '.*' -printf '%f\n' | head -n 1)"
    if [[ -n "$name" && "$(told)" == "1 1" ]]; then
      printf '%s\n' "$name"
      return 0
    fi
    sleep 1
  done
  die "The backup service made no backup."
}
export -f use ready die ask told heard kept
export root url state password
# What an administrator of the database adds beside TableurDB's own.
runuser -u postgres -- psql --quiet --dbname tableurdb --set ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE reporter;
CREATE SCHEMA reports AUTHORIZATION reporter;
SET ROLE reporter;
CREATE TABLE reports.facts AS SELECT generate_series(1, 3) AS n;
CREATE VIEW reports.total AS SELECT sum(n) AS total FROM reports.facts;
RESET ROLE;
CREATE EXTENSION pg_stat_statements;
SQL
# Administration asks; the restore reads the folder the service made.
heard
ask "update backup_service set asked_at = now(), asked_by = (select id from users where id <> '00000000-0000-0000-0000-000000000000' order by created_at limit 1) where asked_at is null and running_since is null"
name="$(kept)"
bash -euo pipefail -c "$backup"
[[ "$(told)" == "1 1" ]] || die "The instance was not told, once, of the backup."
use write "Written after"
[[ "$(use rows | wc -l)" == 3 ]] || die "The row written after the backup is not there."
# It holds the image added above, and the certificates.
held() { tar -tzf "/var/lib/tableurdb-backups/$name/$1.tar.gz"; }
grep -q '[^/]$' <<<"$(held files_data)" || die "The backup holds no file."
grep -qxF ./authority.key.enc <<<"$(held tls_data)" ||
  die "The backup lacks the authority's key."
asked="$(ask "select now()")"
bash -euo pipefail -c "${restore//tableurdb-YYYYMMDDTHHMMSSZ/$name}"
ready
# What a restore that was cut goes by (scripts/restore-switch.sh): the mark of
# the instance restored, not the one the backup held.
[[ "$(ask "select (value #>> '{}')::timestamptz > '$asked' from instance_settings where key = 'servedSince'")" == "t" ]] ||
  die "TableurDB has not written that it serves what was restored."
[[ "$(use rows | sort | tr '\n' ' ')" == "Alpha Bravo " ]] || die "The restore did not bring back what the backup held."
[[ "$(ask "select total || ' ' || (select count(*) from pg_extension where extname = 'pg_stat_statements') from reports.total")" == "6 1" ]] ||
  die "The restore did not bring back what someone else had added."
if [[ "$(ask "select count(*) from pg_database where datname like 'tableurdb%'")" != "1" ]] || [[ -e /var/lib/tableurdb-restore ]]; then
  die "The restore left something beside what it restored."
fi
# The account signs in anew, its password and its second factor read by
# the restored instance.
state="$(use sign-in)"
[[ "$(use rows | wc -l)" == 2 ]] || die "The session of a new sign-in reads nothing."
# As the dump was taken: before the instance was told of it.
[[ "$(told)" == "0 0" ]] || die "The restore kept what was written after the backup."
echo "TableurDB runs on this machine without a container."
