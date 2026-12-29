#!/usr/bin/env bash
# The instance scanned by ZAP (Apache-2.0, its image pinned by digest), on
# the stack scripts/verify/stack.sh started, in two passes of its
# automation framework:
#
#   baseline  the web app as anyone reaches it, crawled (its links, then a
#             browser) and read without attacking it;
#   api       the public API from its base's OpenAPI document with its
#             token, and the administration API from its own with its
#             token, attacked (active scan) for the time it is given,
#             one request at a time: a rule that compares two reads (SQL
#             injection by true and false conditions) took a row another
#             thread of the scan wrote between them for an injection.
#
# Every attack must reach the code: one the API's rate limit refuses is
# answered 429, and a rule that compares two answers took that for an
# injection too. So its limits are raised to their top first, as an operator
# does for many people behind one address (load.sh does the same), the
# scan is paced under them, and a request the instance refused for a limit,
# by its own count, fails the scan. A file sent counts under a limit of its
# own, whose top is lower: one address of the document, never all the pace.
#
# Each alert is decided by scripts/verify/zap-rules.tsv (its id, then
# FAIL, WARN or IGNORE), or else by its risk and ZAP's confidence in it
# (`byRisk`, scripts/verify/verdicts.mjs). It prints counts only. The SARIF
# reports it leaves, without the tokens, are for code scanning, which
# maintainers alone read: what fails, and what warns with no rule to say
# why (scripts/verify/sarif-for-code-scanning.mjs), in
# $VERIFY_DIR/zap/baseline.sarif and api.sarif.
#
#   scripts/verify/zap.sh                      # 30 minutes of attacks
#   VERIFY_ZAP_MINUTES=120 scripts/verify/zap.sh
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
here="$root/scripts/verify"
image="ghcr.io/zaproxy/zaproxy:2.17.0@sha256:9624669db72f54d86c4b46a7064518bd9bf79d8c61a4c31befa9923489f328af"
minutes="${VERIFY_ZAP_MINUTES:-30}"
if ! [[ "$minutes" =~ ^[0-9]+$ ]]; then
  echo "Not a whole number of minutes: $minutes" >&2
  exit 2
fi
eval "$("$here/stack.sh" env)"
export NODE_EXTRA_CA_CERTS="$VERIFY_CA"

out="$VERIFY_DIR/zap"
rm -rf "$out"
mkdir -p "$out"
chmod 777 "$out"
curl --fail --silent --show-error --cacert "$VERIFY_CA" \
  -H "Authorization: Bearer $VERIFY_API_TOKEN" \
  "$VERIFY_URL/api/v1/bases/$VERIFY_BASE_ID/openapi.json" >"$out/public.json"
curl --fail --silent --show-error --cacert "$VERIFY_CA" \
  "$VERIFY_URL/api/v1/admin/openapi.json" >"$out/admin.json"

context() {
  cat <<YAML
env:
  contexts:
    - name: instance
      urls:
        - $VERIFY_URL
      includePaths:
        - $VERIFY_URL.*
  parameters:
    failOnError: true
    failOnWarning: false
    progressToStdout: false
YAML
}

reports() { # name
  cat <<YAML
  - type: report
    parameters:
      template: traditional-json
      reportDir: /zap/wrk
      reportFile: $1-report.json
YAML
}

{
  context
  cat <<YAML
jobs:
  - type: spider
    parameters:
      context: instance
      maxDuration: 5
  - type: spiderAjax
    parameters:
      context: instance
      maxDuration: 5
      browserId: firefox-headless
  - type: passiveScan-wait
    parameters:
      maxDuration: 15
YAML
  reports baseline
} >"$out/baseline.yaml"

# Each API is sent its own token, and nothing else is.
# Requests a minute from one address, each at its top.
limits=(rate.api=6000 rate.upload=1200)
delay=15 # ms between two requests of one thread: some 4,000 a minute at most
{
  context
  cat <<YAML
jobs:
  - type: replacer
    parameters:
      deleteAllRules: true
    rules:
      - description: the administration API's token
        url: "$VERIFY_URL/api/v1/admin/.*"
        matchType: req_header
        matchString: Authorization
        matchRegex: false
        replacementString: "Bearer $VERIFY_ADMIN_TOKEN"
      - description: the public API's token
        url: "$VERIFY_URL/api/v1/(?!admin/).*"
        matchType: req_header
        matchString: Authorization
        matchRegex: false
        replacementString: "Bearer $VERIFY_API_TOKEN"
  - type: openapi
    parameters:
      apiFile: /zap/wrk/public.json
      context: instance
  - type: openapi
    parameters:
      apiFile: /zap/wrk/admin.json
      context: instance
  - type: passiveScan-wait
    parameters:
      maxDuration: 15
  - type: activeScan
    parameters:
      context: instance
      threadPerHost: 1
      # At most one request each $delay ms, under the limits set below.
      delayInMs: $delay
      maxScanDurationInMins: $minutes
      maxRuleDurationInMins: $(((minutes + 9) / 10))
  - type: passiveScan-wait
    parameters:
      maxDuration: 15
YAML
  reports api
} >"$out/api.yaml"
chmod 644 "$out/baseline.yaml" "$out/api.yaml" "$out/public.json" "$out/admin.json"

zap() { # name
  # What it prints names what it found: it stays on this machine.
  docker run --rm --network host --volume "$out:/zap/wrk:rw" "$image" \
    zap.sh -cmd -autorun "/zap/wrk/$1.yaml" >"$out/$1.log" 2>&1 || true
}
zap baseline
node "$here/fixture.mjs" limits "${limits[@]}"
zap api

echo "ZAP 2.17.0, ${minutes} minutes of active scan against $VERIFY_URL"
status=0
for name in baseline api; do
  echo "== $name"
  if [[ ! -f "$out/$name-report.json" ]]; then
    echo "ZAP wrote no report." >&2
    status=1
    continue
  fi
  node "$here/verdicts.mjs" zap "$out/$name-report.json" "$here/zap-rules.tsv" || status=1
  # Code scanning keeps what was found, not the tokens it was found with.
  sed -e "s/$VERIFY_API_TOKEN/[token]/g" -e "s/$VERIFY_ADMIN_TOKEN/[token]/g" \
    "$out/$name-report.json" >"$out/$name-redacted.json"
  node "$here/sarif-for-code-scanning.mjs" "$out/$name-redacted.json" \
    "$here/zap-rules.tsv" "$out/$name.sarif"
done
echo "== limits"
node "$here/client.mjs" limited || status=1
exit "$status"
