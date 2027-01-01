#!/usr/bin/env bash
# Builds TableurDB in this checkout, to run without a container
# (docs/operations.md, "Without a container"): the server and the web app,
# then only what they need to run. The build records what it is (ADR 0048):
# the version in package.json, the commit, and the date, which the app
# reports in Administration > Health and `tableurdb version`.
#
#   scripts/build-native.sh
#
# Needs the Node.js package.json asks for and pnpm, and installs from the
# lockfile alone. Run it again after `git checkout` of
# another version, the service stopped. It warns, without stopping, when
# the checkout is not a release: changes not committed, or HEAD is not the
# tag v<version>.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"
# Built with the Node.js that will run it: the units look there first, where
# root's own PATH may find the distribution's, or leave that place out (after
# `sudo` on Red Hat's family).
PATH="/usr/local/bin:$PATH"

warn() { printf 'warning: %s\n' "$1" >&2; }
die() {
  printf 'error: %s\n' "$1" >&2
  exit 1
}

version="$(sed -n 's/^  "version": *"\([^"]*\)".*/\1/p' package.json | head -n 1)"
: "${version:?no version in package.json}"

# The Node.js the product asks for (package.json, devEngines): that major
# version or a later one. The image runs the one docker/Dockerfile names.
wanted="$(sed -n 's/^      "version": *">=\([0-9][0-9]*\)".*/\1/p' package.json | head -n 1)"
: "${wanted:?no Node.js version in package.json}"
command -v node >/dev/null || die "Node.js $wanted or later is needed, and node is not on the PATH."
found="$(node --version)"
found="${found#v}"
major="${found%%.*}"
case "$major" in
  '' | *[!0-9]*) die "node --version answered $found, which names no version." ;;
esac
# Both are digits alone, read above: nothing else is compared as a number.
if [[ "$major" -lt "$wanted" ]]; then
  die "Node.js $wanted or later is needed, and $(command -v node) is $found."
fi
command -v pnpm >/dev/null || die "pnpm is needed, and is not on the PATH (npm install --global pnpm)."

commit="$(git rev-parse HEAD 2>/dev/null || true)"
if [[ -z "$commit" ]]; then
  warn "not a git checkout: the build will not record its commit."
else
  if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
    warn "changes not committed: the build is not exactly commit ${commit:0:12}."
  fi
  if ! git tag --points-at HEAD | grep -Fx "v$version" >/dev/null; then
    warn "HEAD is not the release tag v$version: this is a development build."
  fi
fi

export TABLEURDB_VERSION="$version"
export TABLEURDB_COMMIT="$commit"
export TURBO_TELEMETRY_DISABLED=1
# Nothing asks a question, and nothing is taken that the lockfile does not name.
export CI=true

# This machine's binaries alone: pnpm-workspace.yaml asks for those of every
# machine the product is developed on.
own=(--os current --cpu current)
pnpm install --frozen-lockfile "${own[@]}" --filter '@tableurdb/api...' --filter '@tableurdb/web...'
pnpm --filter @tableurdb/api build
pnpm --filter @tableurdb/web build
# What built them goes: only what the server loads when it runs stays.
pnpm install --frozen-lockfile "${own[@]}" --prod --filter @tableurdb/api

printf 'Built TableurDB %s (commit %s).\n' "$version" "${commit:0:12}"
