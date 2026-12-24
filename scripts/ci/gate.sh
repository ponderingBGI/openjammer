#!/usr/bin/env bash
# The merge gate: may this pull request be merged?
#
# It reads the results of the jobs in `ci.yml` (`NEEDS`, which is
# `toJSON(needs)`) and passes only when every one of them succeeded. A job may
# be skipped only when the "Quick checks" job said in so many words that
# this change does not need it. Anything else is red: a job that failed, was
# cancelled or skipped for another reason, one that nobody listed here, a
# selection that is missing.
#
# One exception: a Mac that froze is stopped at its time limit, and "macOS
# again" does its work on another. Then that one's result counts.
#
# `gate.sh --self-test` proves that, and the gate job runs it first.
set -euo pipefail

judge() { # $1 = toJSON(needs); prints what is wrong, one line each
  jq -nr '
    input as $given
    | ($given["macos-native"].result) as $mac
    | ($given["macos-again"].result) as $again
    | (if $mac == "cancelled" and $again == "success" then $given | .["macos-native"].result = "success"
       elif $mac != "cancelled" and $again == "skipped" then $given | .["macos-again"].result = "success"
       else $given end) as $needs
    # Which answer of the selection asks for each job that may be skipped.
    | {
      "core": "core",
      "app-core": "app",
      "desktop": "app",
      "shell": "shell",
      "windows-native": "native",
      "arm64-native": "native",
      "macos-native": "native"
    } as $optional
    | ($needs.quick.outputs // {}) as $chosen
    | (["quick", "macos-again"] + ($optional | keys)) as $known
    | ($known - ($needs | keys) | map("\(.): the gate does not wait for it")),
      ($needs | to_entries | map(
        select(.value.result != "success")
        | select((
            .value.result == "skipped"
            and $optional[.key] != null
            and $chosen[$optional[.key]] == "false"
          ) | not)
        | "\(.key): \(.value.result // "no result")"))
    | .[]' <<<"$1"
}

gate() {
  local wrong
  wrong="$(judge "$1")" || { echo "::error::the gate could not read the results"; return 1; }
  if [ -n "$wrong" ]; then
    while read -r line; do echo "::error::$line"; done <<<"$wrong"
    return 1
  fi
  echo "Every job this change needs has passed."
}

self_test() {
  local bad=0 all='{
    "quick": {"result": "success", "outputs": {"core": "true", "shell": "true", "app": "true", "native": "true"}},
    "core": {"result": "success"}, "app-core": {"result": "success"}, "desktop": {"result": "success"},
    "shell": {"result": "success"}, "windows-native": {"result": "success"},
    "arm64-native": {"result": "success"}, "macos-native": {"result": "success"},
    "macos-again": {"result": "skipped"}}'
  check() { # $1 = pass|red, $2 = what it is, $3 = jq change to the all-green results
    local got=red
    if gate "$(jq "$3" <<<"$all")" >/dev/null 2>&1; then got=pass; fi
    if [ "$got" = "$1" ]; then echo "ok   $2: $got"; else echo "FAIL $2: $got, not $1"; bad=1; fi
  }
  local no_core='.quick.outputs.core = "false" | .core.result = "skipped"'
  local no_native='.quick.outputs.native = "false" | .["windows-native", "arm64-native", "macos-native"].result = "skipped"'
  check pass "all green" '.'
  check pass "the engine is not needed" "$no_core"
  check pass "only the page changed" "$no_core | $no_native"' | .quick.outputs.shell = "false" | .shell.result = "skipped"'
  check pass "only words changed" '.quick.outputs[] = "false" | (.[] | select(has("outputs") | not)).result = "skipped"'
  check pass "a job that was not needed ran and passed" '.quick.outputs.core = "false"'
  check red "a needed job was skipped" '.core.result = "skipped"'
  check red "a job was skipped for the answer about another" '.quick.outputs.core = "false" | .shell.result = "skipped"'
  check red "a job that was not needed ran and failed" '.quick.outputs.core = "false" | .core.result = "failure"'
  check red "the selection said nothing" '.quick.outputs = {} | .core.result = "skipped"'
  check red "the quick checks failed, so all was skipped" 'map_values(.result = "skipped") | .quick.result = "failure"'
  check red "they failed after the selection left all out" '.quick.outputs[] = "false" | map_values(.result = "skipped") | .quick.result = "failure"'
  check red "a job is missing from needs" 'del(.["app-core"])'
  check red "a job without a rule was skipped" '.newcomer.result = "skipped"'
  check pass "a Mac froze, and another did its work" '.["macos-native"].result = "cancelled" | .["macos-again"].result = "success"'
  check red "a Mac froze, and no other took over" '.["macos-native"].result = "cancelled"'
  check red "two Macs froze" '.["macos-native", "macos-again"].result = "cancelled"'
  check red "a Mac froze, and the other found a fault" '.["macos-native"].result = "cancelled" | .["macos-again"].result = "failure"'
  check red "a fault on the Mac is not made good by another" '.["macos-native"].result = "failure" | .["macos-again"].result = "success"'
  check red "the gate does not wait for the other Mac" 'del(.["macos-again"])'
  local job result
  for job in quick core app-core desktop shell windows-native arm64-native macos-native; do
    for result in failure cancelled; do check red "$job: $result" ".[\"$job\"].result = \"$result\""; done
  done
  if gate "" >/dev/null 2>&1; then echo "FAIL no results at all passed"; bad=1; fi
  if gate "not json" >/dev/null 2>&1; then echo "FAIL unreadable results passed"; bad=1; fi
  return "$bad"
}

if [ "${1:-}" = "--self-test" ]; then self_test; else gate "${NEEDS:?}"; fi
