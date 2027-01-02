#!/usr/bin/env bash
# What an operator downloads to install a version or to update to it: the
# Compose files and the scripts that run them, laid out as in the
# repository, with the image given in place of the one a checkout builds
# (ADR 0201). Written on the standard output: what each release carries as
# tableurdb.tar.gz.
#
#   scripts/release-archive.sh tableurdb:local > tableurdb.tar.gz
#
# It never holds a `.env`, a secret or a certificate: unpacked over an
# install, it replaces the version's files and leaves the operator's.
# The same commit gives the same bytes, with the GNU tar every Linux has.
set -euo pipefail

if [[ $# -ne 1 || ! "$1" =~ ^[A-Za-z0-9][A-Za-z0-9._/:@-]*$ ]]; then
  echo "usage: scripts/release-archive.sh <image>" >&2
  exit 2
fi
image="$1"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Dated as the commit is, or not at all outside a checkout.
made="${SOURCE_DATE_EPOCH:-$(git -C "$root" log -1 --format=%ct 2>/dev/null || true)}"
if [[ ! "$made" =~ ^[0-9]+$ ]]; then made=0; fi
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
install="$work/tableurdb"
mkdir -p "$install/docker" "$install/scripts"

# A Compose file with the image given, and nothing to build.
pinned() {
  awk -v image="$image" '
    { match($0, /^ */); indent = RLENGTH }
    building && indent > level { next }
    { building = 0 }
    /^ +build:$/ { building = 1; level = indent; next }
    /^ +image: tableurdb:local$/ {
      printf "%*simage: %s\n%*spull_policy: missing\n", indent, "", image, indent, ""
      next
    }
    { print }
  ' "$1"
}

for file in compose.yml compose.managed.yml; do
  pinned "$root/docker/$file" >"$install/docker/$file"
  if grep -E '^ +build:|tableurdb:local' "$install/docker/$file" |
    grep -vE "^ +image: $image\$" >&2 ||
    ! grep -Eq "^ +image: $image\$" "$install/docker/$file"; then
    echo "$file does not run $image alone." >&2
    exit 1
  fi
done
cp "$root"/docker/{compose.ca.yml,compose.extensions.yml,compose.proxy.yml,compose.s3.yml,compose.secrets.yml,compose.tls.yml,.env.example} \
  "$install/docker/"
# The scripts an operator runs, and those these read.
cp "$root"/scripts/{backup,restore,install,compose}.sh \
  "$root"/scripts/{env-file,secret-files,database-dump,restore-switch}.sh "$install/scripts/"
cp "$root/LICENSE" "$install/"

find "$install" -type d -exec chmod 755 {} +
find "$install" -type f -exec chmod 644 {} +
chmod 755 "$install"/scripts/{backup,restore,install,compose}.sh
tar --create --directory "$work" --sort=name --format=ustar \
  --mtime="@$made" --owner=0 --group=0 --numeric-owner tableurdb | gzip --no-name --best
