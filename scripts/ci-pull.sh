#!/usr/bin/env bash
# Pulls one image, and tries again when the registry does not answer.
# The engines' job and the sample suites pull what they start first
# (`ci-pull-engines.sh`): a registry has answered 404, and the suite then
# fails before a test runs.
#
#   scripts/ci-pull.sh mcr.microsoft.com/mssql/server:2022-latest
#
# PULL_ATTEMPTS (5) and PULL_PAUSE_SECONDS (5, times the attempt) bound
# the retries. Both are read as numbers only once they are digits: in
# arithmetic, bash runs what such a value holds.
set -euo pipefail

image="${1:?an image name}"

# A number from the environment, or the refusal. Nothing is pulled before.
case "${PULL_ATTEMPTS:-5}" in
  *[!0-9]* | 0*) echo "PULL_ATTEMPTS is not a number." >&2; exit 1 ;;
esac
case "${PULL_PAUSE_SECONDS:-5}" in
  *[!0-9]*) echo "PULL_PAUSE_SECONDS is not a number." >&2; exit 1 ;;
esac
attempts="${PULL_ATTEMPTS:-5}"
pause="${PULL_PAUSE_SECONDS:-5}"

try=1
while [[ "$try" -le "$attempts" ]]; do
  if docker pull "$image"; then
    exit 0
  fi
  if [[ "$try" -eq "$attempts" ]]; then
    exit 1
  fi
  sleep "$((try * pause))"
  try=$((try + 1))
done
