#!/usr/bin/env bash
# The instance's APIs fuzzed from their own OpenAPI documents by
# Schemathesis (MIT, its image pinned by digest), on the stack
# scripts/verify/stack.sh started: the public API of its base with its
# token, then the administration API with its own. Every response is
# checked for a server error, a status code, a content type or a body the
# document does not declare. It spends the time it is given, repeating
# its fuzzing until then, at a pace the default rate limit lets through
# (600 a minute for both APIs together).
#
#   scripts/verify/fuzz.sh                    # ten minutes
#   VERIFY_FUZZ_SECONDS=10800 scripts/verify/fuzz.sh
#   VERIFY_SEED=42 scripts/verify/fuzz.sh     # another seed (20261204)
#
# Prints counts, the seed and the version, and on a failure what kept it
# from testing, each failed case and what the server logged of its errors;
# the same run, on a local stack, shows every case (`schemathesis.log`
# beside its reports).
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
here="$root/scripts/verify"
image="schemathesis/schemathesis:4.34.4@sha256:1d25affc81d9ba08d6a6720ec645d6b95722b510d6ca69ff4395ef146d3270fe"
seed="${VERIFY_SEED:-20261204}"
seconds="${VERIFY_FUZZ_SECONDS:-600}"
for number in "$seed" "$seconds"; do
  if ! [[ "$number" =~ ^[0-9]+$ ]]; then
    echo "Not a whole number: $number" >&2
    exit 2
  fi
done
eval "$("$here/stack.sh" env)"

# Schemathesis sees this folder alone, not the stack's, which holds its
# secrets: the documents, the authority, and what it writes.
out="$VERIFY_DIR/fuzz"
rm -rf "$out"
mkdir -p "$out"
chmod 777 "$out"
cp "$VERIFY_CA" "$out/authority.crt"

# The documents, as a client reads them: the base's with its token.
curl --fail --silent --show-error --cacert "$VERIFY_CA" \
  -H "Authorization: Bearer $VERIFY_API_TOKEN" \
  "$VERIFY_URL/api/v1/bases/$VERIFY_BASE_ID/openapi.json" >"$out/public.json"
curl --fail --silent --show-error --cacert "$VERIFY_CA" \
  "$VERIFY_URL/api/v1/admin/openapi.json" >"$out/admin.json"
# The files have an address of their own, outside /api/v1: each operation is
# sent where a client would send it.
node "$here/whole-paths.mjs" "$out/public.json" "$VERIFY_URL"
chmod 644 "$out/public.json" "$out/admin.json" "$out/authority.crt"

fuzz() { # name, the API's address, its token, seconds
  mkdir -p "$out/$1"
  chmod 777 "$out/$1"
  # What it prints holds each case it sent: it stays on this machine.
  local code=0
  docker run --rm --network host --volume "$out:/verify" "$image" \
    run "/verify/$1.json" --url "$2" \
    --header "Authorization: Bearer $3" \
    --tls-verify /verify/authority.crt \
    --checks not_a_server_error,status_code_conformance,content_type_conformance,response_schema_conformance \
    --seed "$seed" --max-time "$4" --rate-limit 400/m \
    --report json --report-dir "/verify/$1" \
    >"$out/$1/schemathesis.log" 2>&1 || code=$?
  # 1 when it found something; anything else, it could not run.
  echo "$code" >"$out/$1/exit"
}

# Two thirds of the time for the public API, the rest for Administration's,
# whose settings would put the instance in maintenance: it goes last.
fuzz public "$VERIFY_URL" "$VERIFY_API_TOKEN" "$((seconds * 2 / 3))"
# Both APIs count against one limit a minute: the next starts on a new one.
sleep 61
fuzz admin "$VERIFY_URL/api/v1/admin" "$VERIFY_ADMIN_TOKEN" "$((seconds / 3))"

# What a failure needs to be played again where it was found: each failed
# case as Schemathesis tells it (the request, the answer, and the command
# that sends it again, the token filtered out), and before them what kept
# it from testing an operation (an address that did not answer in time),
# at most `lines` of them. The stack holds made-up data only.
cases() { # name, lines
  awk -v most="$2" '/^=+ (ERRORS|FAILURES) =+$/ { on = 1 }
    on && shown < most { print; shown++ }
    /^=+ SUMMARY =+$/ { on = 0 }' "$out/$1/schemathesis.log"
}

echo "Schemathesis 4.34.4, seed $seed, ${seconds} s against $VERIFY_URL"
status=0
for name in public admin; do
  echo "== $name API"
  report=("$out/$name"/json-*.json)
  if [[ ! -f "${report[0]}" ]]; then
    echo "Schemathesis wrote no report (exit $(cat "$out/$name/exit"))." >&2
    status=1
    continue
  fi
  if ! node "$here/verdicts.mjs" fuzz "${report[0]}"; then
    status=1
    cases "$name" 400
  fi
done
# The server's own count of what it answered with an error of its own,
# and, when there is one, what it logged of each: the error's kind, code
# and frames, never its message or a value it carried.
if ! NODE_EXTRA_CA_CERTS="$VERIFY_CA" node "$here/client.mjs" server-errors; then
  status=1
  "$here/stack.sh" compose logs --no-color --no-log-prefix app 2>/dev/null |
    grep -E '"level":(50|60)' | tail -n 40 || true
fi
exit "$status"
