# shellcheck shell=bash
# shellcheck disable=SC2034,SC2154 # shared with the scripts that source this
# Sourced by the scripts that restore a backup beside what an instance holds,
# then switch to it: scripts/restore.sh in a stack, scripts/restore-native.sh
# without a container. What both do is here, once: the codes they end on, the
# room they ask for, the switch, and the rule by which what a run left is
# judged, whether it stopped by itself or was cut, killed or with the machine.
#
# The rule: what the application has served may hold someone's work, so that
# nothing of it is undone, nor replaced without being asked; what nobody can
# have used is put back.
#
# They set `instance_db`, the database in service, `instance_owner`, the role
# that owns its tables, `logs`, the command that shows what the application
# says, `replace_served`, whether that option was given, and `app_ran`, whether
# the application ran when they began. They define:
#   in_db             psql as the superuser, on a database nothing here renames
#   as_owner <name>   psql as the tables' owner, on the database named
#   app_runs          whether the application runs, or is on its way up
#   app_healthy       whether it says that it is healthy
#   wait_for_app      waits for that, RESTORE_START_SECONDS at most
#   stop_app, start_app
#   start_what_ran    starts what ran before, if something did
#   files_back        undoes `FOLDER_SWITCH` in every folder, or says where not
#   forget_old_files  takes out of every folder what a switch or a cut run left

# The code to end on, once a script has said which: a command that failed
# ends on a code of its own, psql on 3, which is not what 3 says here.
decided=""
trap 'exit "${decided:-1}"' EXIT
stop_on_signals() {
  trap 'decided=129; exit 129' HUP
  trap 'decided=130; exit 130' INT
  trap 'decided=143; exit 143' TERM
}
stop_on_signals

say() { printf '== %s\n' "$*"; }
refuse() {
  echo "$1" >&2
  decided="${2:-1}"
  exit "$decided"
}

# Two at once would undo each other's work: one typed again, say, while the
# one before it, its session lost, still puts things back. Asked without a
# wait of its own, which not every `flock` has; macOS has none at all.
alone() { # <a file that is this instance's, held open until the end>
  local _
  if ! command -v flock >/dev/null; then return 0; fi
  exec 9<"$1"
  for _ in {1..5}; do
    if flock -n 9; then return 0; fi
    sleep 1
  done
  refuse "Another restore is running, or something it started has not ended. Nothing was changed: run this again once it has."
}

# What the environment or a command says is taken for a number only once
# it is digits: in arithmetic, bash runs what such a value holds. And with
# no zero in front, which bash reads as octal: 0600 would be 384, and 090,
# no number to it, ends the command that reads it and lets the script go on
# past it (the wait for a healthy application, the room there is).
whole_number() {
  case "${1:-}" in
    '' | *[!0-9]* | 0?*) refuse "$2 is not a number: digits, with no zero in front." ;;
  esac
}

# The temporary database, the one it replaced until the application has
# started, and that one once it is no longer needed. While the second
# exists a switch is under way, and a later run goes by what the two say of
# it (`switch_state`).
new_db=tableurdb_restore_new
old_db=tableurdb_restore_old
spent_db=tableurdb_restore_spent

# What a run that stops says of the instance, and the copy an earlier switch
# left, which this run keeps until its own backup has passed its checks.
unchanged="Nothing was changed."
kept_before=""

in_switch() {
  in_db --set=db="$instance_db" --set=old="$old_db" --set=new="$new_db" "$@"
}
drop_database() {
  in_db --set=name="$1" >/dev/null <<'SQL'
SET client_min_messages = warning;
DROP DATABASE IF EXISTS :"name" WITH (FORCE);
SQL
}
make_copy() {
  in_db --set=name="$new_db" --set=owner="$instance_owner" >/dev/null <<'SQL'
CREATE DATABASE :"name" OWNER :"owner" TEMPLATE template0;
SQL
  # Kept with the copy, for the run that settles this one if it is cut.
  if [[ -n "$app_ran" ]]; then return 0; fi
  in_db --set=name="$new_db" >/dev/null <<'SQL'
COMMENT ON DATABASE :"name" IS 'TableurDB did not run when this restore began.';
SQL
}
# Whether the application ran when the restore that made this database began:
# `t` or `f`, and nothing when there is no such database.
ran_before() {
  in_db -At --set=name="$1" <<'SQL'
SELECT shobj_description(oid, 'pg_database') IS NULL FROM pg_database WHERE datname = :'name';
SQL
}
# Asked again for half a minute: a server this very copy left without room
# may be on its way back up.
forget_copy() {
  local _
  for _ in {1..15}; do
    if drop_database "$new_db" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  echo "The copy this restore was making could not be removed, and takes its room on the disk: once PostgreSQL answers, run this script again, or drop the database $new_db." >&2
  return 1
}
# How a run that stops before its switch leaves things.
leave_copy() {
  if forget_copy && [[ -n "$unchanged" ]]; then echo "$unchanged" >&2; fi
}

# Read to their end, through gzip's own check: `tar -t` alone stops at the
# archive's last entry and does not see what comes after it.
# shellcheck disable=SC2016 # run by another bash, where it expands
ARCHIVE_SIZE='set -o pipefail
gzip -dc | tar -tvf - | awk "{ bytes += \$3; entries++ } END { if (!entries) exit 1; printf \"%.0f %d\n\", bytes, entries }"'
# The whole dump, every table's data included: its table of contents alone
# is at its start, and a dump cut further on would pass.
DUMP_SIZE='set -o pipefail
pg_restore -f - | wc -c'

# Room for the second copy, by file system: several places may share one.
room_keys=()
room_free=()
room_need=()
need_room() { # <what `df -Pk` says of a place> <the place, in words> <KiB>
  local i key free
  read -r key free <<<"$(awk 'NR == 2 { print $1 ":" $2, $4 }' <<<"$1")"
  whole_number "$free" "The free space of $2"
  for ((i = 0; i < ${#room_keys[@]}; i++)); do
    if [[ "${room_keys[i]}" = "$key" ]]; then
      room_need[i]=$((room_need[i] + $3))
      return 0
    fi
  done
  room_keys+=("$key")
  room_free+=("$free")
  room_need+=("$3")
}
# The same for an archive, from what ARCHIVE_SIZE said of it.
need_room_for() { # <what `df -Pk` says> <its name> <its bytes and its entries>
  whole_number "${3% *}" "The size of $2 in the backup"
  whole_number "${3#* }" "The file count of $2 in the backup"
  need_room "$1" "$2" $((${3% *} / 1024 + ${3#* } * 4))
}
check_room() { # <what else may be done, in words>
  local i kept=""
  if [[ -n "$kept_before" ]]; then
    kept=" What the restore before this one replaced takes some: the database $old_db can be dropped once nobody needs it."
  fi
  for ((i = 0; i < ${#room_keys[@]}; i++)); do
    if [[ "${room_need[i]}" -gt "${room_free[i]}" ]]; then
      refuse "Not enough room to keep what is there until the restore has succeeded: about $((room_need[i] / 1024)) MiB needed, $((room_free[i] / 1024)) MiB free on ${room_keys[i]%%:*}.$kept Free some$1." 4
    fi
  done
}

# What `tableurdb keys status` said of the copy, when it did not end well.
refuse_key() {
  printf '%s\n' "$1" | tail -n 4 >&2
  case "$1" in
    *"open with no key"*)
      refuse "AUTH_ENCRYPTION_KEY does not open what this backup sealed. Set the key it was made with, or add that key to AUTH_ENCRYPTION_PREVIOUS_KEYS, then run this again." 3
      ;;
  esac
  refuse "The backup's sealed values could not be checked against AUTH_ENCRYPTION_KEY."
}

# What is done inside a folder of the instance, standing in it, by `sh -e`.
# The backup's content comes beside what is there, on the same file system.
FOLDER_UNPACK='rm -rf .tableurdb-restore-new
mkdir .tableurdb-restore-new
tar -C .tableurdb-restore-new -xzf -'
# The old content moves aside first, whole, then the new takes the root,
# with the owner and mode the backup gave it.
FOLDER_SWITCH='stat -c "%u:%g %a" . > .tableurdb-restore-root
mkdir -p .tableurdb-restore-old
find . -mindepth 1 -maxdepth 1 ! -name ".tableurdb-restore-*" -exec mv -t .tableurdb-restore-old -- {} +
: > .tableurdb-restore-moved
find .tableurdb-restore-new -mindepth 1 -maxdepth 1 -exec mv -t . -- {} +
chown --reference=.tableurdb-restore-new .
chmod --reference=.tableurdb-restore-new .'
# Back as they were, from what the folder holds: one cut on the way comes
# here too. `.tableurdb-restore-moved` says everything old has left the root,
# so what is there now came from the backup.
# shellcheck disable=SC2016 # run by another shell, where it expands
FOLDER_BACK='if [ -f .tableurdb-restore-moved ]; then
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
FOLDER_FORGET='rm -rf .tableurdb-restore-new .tableurdb-restore-old .tableurdb-restore-moved .tableurdb-restore-root'

# A backup is taken of an instance that serves: the mark it carries is that
# one's (`switch_state`).
unmark_copy() {
  as_owner "$new_db" >/dev/null <<'SQL'
SELECT to_regclass('public.instance_settings') IS NOT NULL AS made \gset
\if :made
  DELETE FROM public.instance_settings WHERE key = 'servedSince';
\endif
SQL
}

# Renames take no time and need the database to themselves. Together in a
# transaction: the instance's name is never without a database. The old one
# is closed to every session, which would keep it from being removed, and
# the application's role is let in to the new one once its files are there
# (`let_in`).
switch_databases() {
  local _
  for _ in 1 2 3 4 5; do
    if in_switch >/dev/null <<'SQL'; then return 0; fi
SELECT pg_terminate_backend(pid) FROM pg_stat_activity
 WHERE datname IN (:'db', :'new') AND pid <> pg_backend_pid();
BEGIN;
REVOKE CONNECT ON DATABASE :"new" FROM PUBLIC;
ALTER DATABASE :"db" RENAME TO :"old";
ALTER DATABASE :"old" WITH ALLOW_CONNECTIONS false;
ALTER DATABASE :"new" RENAME TO :"db";
COMMIT;
SQL
    sleep 2
  done
  refuse "The database could not be switched: something keeps it open."
}
let_in() {
  in_switch >/dev/null <<'SQL'
GRANT CONNECT ON DATABASE :"db" TO PUBLIC;
SQL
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
  state="$(in_switch -At <<'SQL'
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
  as_owner "$instance_db" -At --set=state="$state" <<'SQL'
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
    stop_app >/dev/null 2>&1
    state="$(switch_state)" || return 1
    if [[ "$state" = used ]]; then start_app >/dev/null 2>&1; fi
  fi
  echo "$state"
}

# Well on what it serves, given the time of a check or two when it has just
# started: half a minute at most. One that is stopped is not waited for.
serves_well() {
  local most="${RESTORE_START_SECONDS:-30}"
  if [[ "$most" -gt 30 ]]; then most=30; fi
  app_runs && { app_healthy || RESTORE_START_SECONDS="$most" wait_for_app; }
}

# Puts back what the switch replaced. The application's role is shut out of
# the new database first: whoever starts it meanwhile, after a run cut here,
# serves nothing of what is about to go.
put_back() {
  stop_app >/dev/null 2>&1
  if ! in_switch >/dev/null <<'SQL'; then
REVOKE CONNECT ON DATABASE :"db" FROM PUBLIC;
SQL
    echo "The database cannot be reached to put things back. Nothing more was changed: run this script again once it answers." >&2
    return 1
  fi
  files_back || return 1
  if ! in_switch >/dev/null <<'SQL'; then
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

# Ends a switch whose data has been served. The old database changes name
# first: nothing is put back from then on, and its files can go.
end_switch() {
  if ! in_switch --set=spent="$spent_db" >/dev/null <<'SQL'; then
COMMENT ON DATABASE :"db" IS NULL;
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = :'old';
ALTER DATABASE :"old" RENAME TO :"spent";
SQL
    echo "Could not set aside the database that was replaced: it is kept as $old_db, with its files. Run this script again to remove them." >&2
    return 1
  fi
  forget_old_files || return 1
  drop_database "$spent_db" || {
    echo "Could not remove the old database: $spent_db can go." >&2
    return 1
  }
}

# What is kept of a switch whose application is not well, and what can be
# done about it.
say_both_kept() {
  echo "What was there before it is kept, the database as $old_db, its files beside the new ones. Read what TableurDB says ($logs). Once it is healthy, this script, run again, removes that copy. To put a backup in place of what was served, and of what was written since: --replace-served." >&2
}

# Before a run does anything of its own: what the one before it left. Nobody
# has used what was not served: what was there comes back. What was served
# stays, with what was written in it since, and this run goes no further
# unless it was told to: whoever types the same command again after a cut
# would replace, without a word, what people wrote in between.
settle_earlier() {
  local state
  state="$(settled_state)" ||
    refuse "The database does not say where the restore before this one stands. Run this script again once it answers."
  case "$state" in
    begun | unused)
      echo "An earlier restore stopped midway, before TableurDB served what it gave: putting back what was there before it." >&2
      stage=recovering
      if [[ "$(ran_before "$instance_db")" = t ]]; then app_ran=yes; fi
      put_back || exit 1
      unchanged="This restore changed nothing. The one before it, which stopped midway, was undone: the instance holds what it held before that one."
      stage=proving
      if [[ -n "$app_ran" ]]; then start_what_ran; fi
      ;;
    used)
      if [[ -n "$replace_served" ]]; then
        echo "TableurDB has served what an earlier restore gave: this backup takes its place, as asked." >&2
        kept_before=yes
        unchanged="This restore changed nothing. What the one before it replaced is still kept, the database as $old_db."
      else
        unchanged=""
        if serves_well; then
          stage=recovering
          end_switch || exit 1
          stage=proving
          refuse "An earlier restore stopped midway, once TableurDB had served what it gave. It is finished now, and what was written since stays. Nothing else was restored: to put this backup in place of it all, run this script again." 5
        fi
        echo "TableurDB has served what an earlier restore gave, and is not healthy now. Nothing was changed, for what may have been written since." >&2
        say_both_kept
        refuse "Nothing was restored." 5
      fi
      ;;
  esac
  # Stopped before its switch, it may have left the application stopped on
  # data it never touched.
  local stopped_early=""
  if [[ -z "$app_ran" ]] && [[ "$(ran_before "$new_db")" = t ]]; then stopped_early=yes; fi
  drop_database "$new_db"
  drop_database "$spent_db"
  if [[ -z "$kept_before" ]]; then forget_old_files || exit 1; fi
  if [[ -n "$stopped_early" ]]; then
    echo "An earlier restore stopped before its switch: starting TableurDB again." >&2
    app_ran=yes
    start_what_ran
  fi
}
# That copy goes once this run's own backup has passed its checks, just
# before the switch, which needs its place.
forget_kept_before() {
  if [[ -z "$kept_before" ]]; then return 0; fi
  end_switch || refuse "What the restore before this one replaced is in the way of this one."
  kept_before=""
  unchanged="This restore changed nothing. What the one before it replaced is removed."
}

# How a run that stops in the middle of its switch leaves things.
leave_switch() {
  local state
  if ! state="$(settled_state)"; then
    echo "The database cannot be reached to say whether the restored data was served. Nothing more was changed: run this script again once it answers." >&2
  elif [[ "$state" = used ]] && serves_well; then
    end_switch
    echo "TableurDB already serves what this restore gave: it is finished, and nothing was undone." >&2
  elif [[ "$state" = used ]]; then
    echo "TableurDB has served what this restore gave, and is not healthy now. Nothing was undone, for what may have been written since." >&2
    say_both_kept
  else
    echo "== Putting back what was there" >&2
    if [[ "$state" = none ]]; then
      forget_old_files
      drop_database "$new_db"
    else
      put_back || return
    fi
    start_what_ran
    echo "This restore failed: the instance holds what it held before." >&2
  fi
}
say_unsettled() {
  echo "What the restore before this one left is not settled: run this script again to finish." >&2
}
