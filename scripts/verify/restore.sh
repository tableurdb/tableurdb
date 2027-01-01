#!/usr/bin/env bash
# Loses a machine and brings the instance back from its backup elsewhere,
# as docs/operations.md has an operator do it, and checks nothing is
# missing. An instance is started and filled (scripts/verify/fixture.mjs:
# fields of most types, rows, a link, a view, a shared link, files in the
# object store), and read back. It is backed up twice: by the instance
# itself, when its administrator asks, and by scripts/backup.sh. A row is
# written after, and the instance is removed with its volumes. Then, for
# each backup: it is restored with the same settings (scripts/restore.sh)
# into another stack, started empty for the instance's own, never started
# for the script's, as on a new machine; everything is read again and
# compared, and a row is written. The last one is then restored
# in place: refused under another key, which must leave the instance
# serving, and given back whole under its own.
#
#   scripts/verify/restore.sh             both backups
#   scripts/verify/restore.sh instance    the instance's own alone
#   scripts/verify/restore.sh script      scripts/backup.sh's alone
#
# VERIFY_IMAGE names the image (tableurdb:local), VERIFY_PROJECT the prefix
# of the stacks' projects (tableurdb-verify), VERIFY_PORT their port.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
here="$root/scripts/verify"
prefix="${VERIFY_PROJECT:-tableurdb-verify}"
work="$root/data/verify/$prefix-backups"

makers=("$@")
if [[ ${#makers[@]} -eq 0 ]]; then makers=(instance script); fi
for maker in "${makers[@]}"; do
  case "$maker" in
    instance | script) ;;
    *)
      echo "usage: scripts/verify/restore.sh [instance] [script]" >&2
      exit 2
      ;;
  esac
done

# One stack at a time: the one named here is the one the functions act on.
use() {
  export VERIFY_PROJECT="$1" VERIFY_DIR="$root/data/verify/$1"
}
stack() { "$here/stack.sh" "$@"; }
fixture() { NODE_EXTRA_CA_CERTS="$VERIFY_CA" node "$here/fixture.mjs" "$@"; }
write_row() {
  curl --fail --silent --show-error --cacert "$VERIFY_CA" \
    -H "Authorization: Bearer $VERIFY_API_TOKEN" -H "Content-Type: application/json" \
    -d "{\"records\":[{\"fields\":{\"title\":\"$1\"}}]}" \
    "$VERIFY_URL/api/v1/tables/$VERIFY_TABLE_ID/records" >/dev/null
}
# The Compose files of a stack, as the two scripts an operator runs are
# given them.
composition() {
  options=(-p "$VERIFY_PROJECT" -f compose.yml -f compose.s3.yml
    -f "$VERIFY_DIR/compose.verify.yml")
}

lost="$prefix-lost"
found="$prefix-found"
end() {
  local code=$?
  if [[ "$code" -ne 0 ]]; then
    echo "The restore failed: what the stack said." >&2
    stack logs >&2 || true
  fi
  for project in "$lost" "$found"; do
    use "$project"
    stack down
  done
  rm -rf "$work"
  exit "$code"
}
trap end EXIT

echo "== an instance, filled and read"
rm -rf "$work"
mkdir -p "$work"
chmod 700 "$work"
use "$lost"
stack down
stack up
eval "$(stack env)"
fixture snapshot >"$work/before.json"

for maker in "${makers[@]}"; do
  echo "== backed up: $maker"
  mkdir "$work/$maker"
  if [[ "$maker" == instance ]]; then
    name="$(fixture backup)"
    if ! [[ "$name" =~ ^[a-z0-9_-]+-[0-9]{8}T[0-9]{6}Z$ ]]; then
      echo "Not the name of a backup: $name" >&2
      exit 1
    fi
    stack compose cp "backup:/backups/$name" "$work/$maker/"
  else
    composition
    ENV_FILE="$VERIFY_DIR/compose.env" BACKUP_DIR="$work/$maker" \
      "$root/scripts/backup.sh" "${options[@]}"
  fi
done
write_row "Written after the backups"

# What an operator keeps apart from the machine: its settings, the key
# among them. The tokens are its clients'.
cp -p "$VERIFY_DIR/compose.env" "$VERIFY_DIR/accounts.env" "$work/"
stack down

for maker in "${makers[@]}"; do
  echo "== another stack, then the backup: $maker"
  use "$found"
  stack down
  mkdir -p "$VERIFY_DIR"
  chmod 700 "$VERIFY_DIR"
  cp -p "$work/compose.env" "$VERIFY_DIR/"
  if [[ "$maker" == instance ]]; then
    VERIFY_ACCOUNTS=0 stack up
  else
    stack settings
  fi
  backup=("$work/$maker"/*/)
  if [[ ${#backup[@]} -ne 1 || ! -f "${backup[0]}SHA256SUMS" ]]; then
    echo "Not one backup in $work/$maker." >&2
    exit 1
  fi
  composition
  ENV_FILE="$VERIFY_DIR/compose.env" \
    "$root/scripts/restore.sh" "${backup[0]}" "${options[@]}"

  cp -p "$work/accounts.env" "$VERIFY_DIR/"
  # The authority came back with the backup: clients trust the one they did.
  stack up
  eval "$(stack env)"
  fixture snapshot >"$work/after.json"
  fixture compare "$work/before.json" "$work/after.json"
  # And it takes a write on what it was given back.
  write_row "Written after the restore"
  echo "The backup made by the $maker gave everything back."
done

echo "== the same backup, in place, under another key"
sed "s|^AUTH_ENCRYPTION_KEY=.*|AUTH_ENCRYPTION_KEY=$(openssl rand -base64 32)|" \
  "$work/compose.env" >"$work/other-key.env"
code=0
ENV_FILE="$work/other-key.env" \
  "$root/scripts/restore.sh" --in-place "${backup[0]}" "${options[@]}" || code=$?
if [[ "$code" -ne 3 ]]; then
  echo "Under another key, a restore in place ended with $code, not 3." >&2
  exit 1
fi
write_row "Written after the refusal"

echo "== in place, under its own key"
ENV_FILE="$VERIFY_DIR/compose.env" \
  "$root/scripts/restore.sh" --in-place "${backup[0]}" "${options[@]}"
fixture snapshot >"$work/after.json"
fixture compare "$work/before.json" "$work/after.json"
write_row "Written after the restore in place"
echo "Restored in place, the backup gave everything back."
