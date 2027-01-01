#!/usr/bin/env bash
# A throwaway TableurDB started from an image the way an operator starts it
# (docker/compose.yml, its own TLS, PostgreSQL over verified TLS, the
# migrations), with its files in the object store (compose.s3.yml), under
# a Compose project of its own, on a port of the loopback. Its first
# administrator is made through the install flow, with the tokens the
# verification scripts need. Made-up data only.
#
#   scripts/verify/stack.sh up        start it (again: same volumes, same secrets)
#   scripts/verify/stack.sh settings  write its secrets and its port, start nothing
#   scripts/verify/stack.sh env       what the other scripts read: `eval "$(… env)"`
#   scripts/verify/stack.sh compose … the stack's own `docker compose`
#   scripts/verify/stack.sh cli …     an operator command, in the application
#   scripts/verify/stack.sh logs      what its services said, on failure
#   scripts/verify/stack.sh stop      stop it, volumes and secrets kept
#   scripts/verify/stack.sh down      remove it, its volumes, and its folder
#
# Set by the environment:
#   VERIFY_PROJECT   the Compose project (tableurdb-verify)
#   VERIFY_IMAGE     the image (tableurdb:local, built by scripts/build-image.sh),
#                    or a published one, ghcr.io/tableurdb/tableurdb:X.Y.Z
#   VERIFY_PORT      the port on 127.0.0.1 (3443)
#   VERIFY_S3        1: files in the object store (default); 0: on the volume
#   VERIFY_ACCOUNTS  1: make the first administrator and the tokens (default);
#                    0: start only
#   VERIFY_DOCKER    the folder of the Compose files (the checkout's docker/):
#                    an earlier release's own, to install it as it shipped
#   VERIFY_DIR       where its secrets and tokens are kept (data/verify/<project>)
#   VERIFY_MEMORY    the memory the application is held to, as Compose writes
#                    it (640m): the smallest of docs/operations.md. None by
#                    default: it takes what the machine has
#   VERIFY_OVERLAY   one more Compose file, applied last
#
# `env` names VERIFY_URL, VERIFY_CA (the instance's authority), the tokens
# VERIFY_API_TOKEN (the public API, on the base VERIFY_BASE_ID),
# VERIFY_ADMIN_TOKEN (the administration API) and VERIFY_METRICS_TOKEN,
# and the administrator's VERIFY_EMAIL, VERIFY_PASSWORD, VERIFY_TOTP_SECRET.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
here="$root/scripts/verify"
project="${VERIFY_PROJECT:-tableurdb-verify}"
image="${VERIFY_IMAGE:-tableurdb:local}"
port="${VERIFY_PORT:-3443}"
dir="${VERIFY_DIR:-$root/data/verify/$project}"
docker_dir="${VERIFY_DOCKER:-$root/docker}"
url="https://localhost:${port}"
memory="${VERIFY_MEMORY:-}"

if ! [[ "$port" =~ ^[0-9]+$ ]]; then
  echo "VERIFY_PORT is not a port: $port" >&2
  exit 1
fi
if [[ -n "$memory" ]] && ! [[ "$memory" =~ ^[0-9]+[mg]$ ]]; then
  echo "VERIFY_MEMORY is not an amount such as 640m: $memory" >&2
  exit 1
fi

stack_compose() {
  local files=(-f "$docker_dir/compose.yml")
  if [[ "${VERIFY_S3:-1}" == 1 ]]; then files+=(-f "$docker_dir/compose.s3.yml"); fi
  files+=(-f "$dir/compose.verify.yml")
  if [[ -n "${VERIFY_OVERLAY:-}" ]]; then files+=(-f "$VERIFY_OVERLAY"); fi
  docker compose -p "$project" --env-file "$dir/compose.env" "${files[@]}" "$@"
}

# The secrets of a new stack, kept for its next start: an upgrade starts
# the new image on the volumes and the key the old one made.
write_settings() {
  mkdir -p "$dir"
  chmod 700 "$dir"
  if [[ ! -f "$dir/compose.env" ]]; then
    (
      umask 077
      cat >"$dir/compose.env" <<EOF
POSTGRES_USER=tableurdb
POSTGRES_PASSWORD=$(openssl rand -hex 24)
POSTGRES_DB=tableurdb
AUTH_ENCRYPTION_KEY=$(openssl rand -base64 32)
PUBLIC_URL=$url
METRICS_TOKEN=$(openssl rand -hex 32)
RUSTFS_ACCESS_KEY=$(openssl rand -hex 12)
RUSTFS_SECRET_KEY=$(openssl rand -hex 24)
EOF
    )
  fi
  # The image to run, and the port: a published image is pulled, the one
  # built here is not.
  local service services=(certs prepare indexes)
  # An earlier release has no backup service: named here, it would be one.
  if grep -q '^  backup:' "$docker_dir/compose.yml"; then services+=(backup); fi
  {
    echo "services:"
    for service in "${services[@]}" app; do
      echo "  $service:"
      echo "    image: $image"
      echo "    build: !reset null"
      echo "    pull_policy: missing"
    done
    echo "    ports: !override"
    echo "      - \"127.0.0.1:${port}:4000\""
    if [[ -n "$memory" ]]; then
      echo "    mem_limit: $memory"
      echo "    memswap_limit: $memory"
    fi
  } >"$dir/compose.verify.yml"
}

# An operator command.
cli() {
  stack_compose exec -T app tableurdb "$@"
}

setting() {
  sed -n "s/^$1=//p" "$dir/compose.env" | head -n 1
}

wait_ready() {
  local tries=0
  until curl --fail --silent --cacert "$dir/authority.crt" "$url/ready" >/dev/null; do
    tries=$((tries + 1))
    if [[ "$tries" -gt 60 ]]; then
      echo "The instance did not answer /ready at $url." >&2
      return 1
    fi
    sleep 2
  done
}

up() {
  write_settings
  stack_compose up --detach --no-build --wait --wait-timeout 300 >&2
  # The instance's own authority: every client here verifies TLS by it.
  stack_compose cp app:/data/tls/authority.crt "$dir/authority.crt" >/dev/null
  wait_ready
  if [[ "${VERIFY_ACCOUNTS:-1}" == 1 && ! -f "$dir/accounts.env" ]]; then
    local install_token
    install_token="$(cli install-token | head -n 1)"
    (
      umask 077
      VERIFY_URL="$url" VERIFY_INSTALL_TOKEN="$install_token" \
        NODE_EXTRA_CA_CERTS="$dir/authority.crt" \
        node "$here/fixture.mjs" bootstrap >"$dir/accounts.env.part"
    )
    mv "$dir/accounts.env.part" "$dir/accounts.env"
  fi
  echo "TableurDB answers at $url (project $project, image $image)." >&2
}

print_env() {
  local name value
  if [[ ! -f "$dir/compose.env" ]]; then
    echo "No stack $project here: scripts/verify/stack.sh up first." >&2
    exit 1
  fi
  printf 'export VERIFY_PROJECT=%q\n' "$project"
  printf 'export VERIFY_DIR=%q\n' "$dir"
  printf 'export VERIFY_URL=%q\n' "$url"
  printf 'export VERIFY_CA=%q\n' "$dir/authority.crt"
  printf 'export VERIFY_METRICS_TOKEN=%q\n' "$(setting METRICS_TOKEN)"
  if [[ -f "$dir/accounts.env" ]]; then
    while IFS='=' read -r name value; do
      [[ "$name" =~ ^VERIFY_[A-Z_]+$ ]] || continue
      printf 'export %s=%q\n' "$name" "$value"
    done <"$dir/accounts.env"
  fi
}

case "${1:-}" in
  settings) write_settings ;;
  up) up ;;
  env) print_env ;;
  compose)
    shift
    stack_compose "$@"
    ;;
  cli)
    shift
    cli "$@"
    ;;
  logs)
    if [[ -f "$dir/compose.env" ]]; then
      stack_compose logs --no-color --tail 200
    fi
    ;;
  stop)
    stack_compose down --remove-orphans >&2
    ;;
  down)
    if [[ -f "$dir/compose.env" ]]; then
      stack_compose down --volumes --remove-orphans >/dev/null 2>&1 || true
    fi
    rm -rf "$dir"
    ;;
  *)
    echo "usage: scripts/verify/stack.sh up|settings|env|compose …|cli …|logs|stop|down" >&2
    exit 2
    ;;
esac
