#!/usr/bin/env bash
# Pulls the database images the engines' suites start, each tried again
# when its registry does not answer (`ci-pull.sh`): one refusal failed the
# whole suite before a test ran. The one list of them; its test holds it to
# the images the suites name.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
images=(
  postgres:17
  postgres:18
  mysql:8.4
  mariadb:11.4
  gvenzl/oracle-free:23-slim-faststart
  mcr.microsoft.com/mssql/server:2022-latest
)
for image in "${images[@]}"; do
  "$here/ci-pull.sh" "$image"
done
