#!/usr/bin/env bash
# The merge gate: may this pull request be merged?
#
# It reads the results of the jobs in `ci.yml` (`NEEDS`, which is
# `toJSON(needs)`) and passes only when every one of them succeeded. A job may
# be skipped only when the "Affected selection" job said in so many words that
# this change does not need it. Anything else is red: a job that failed, was
# cancelled or skipped for another reason, one that nobody listed here, a
# selection that is missing.
#
# `gate.sh --self-test` proves that, and the gate job runs it first.
set -euo pipefail

judge() { # $1 = toJSON(needs); prints what is wrong, one line each
  jq -nr '
    input as $needs
    # Which answers of the selection ask for each job that may be skipped.
    | {
      "app-core": ["app"],
      "desktop": ["app"],
      "shell": ["shell"],
      "web": ["web"],
      "windows-native": ["native"],
      "arm64-native": ["native"],
      "macos-native": ["native"],
      "doctor": ["shell", "web"]
    } as $optional
    | ($needs.changes.outputs // {}) as $chosen
    | (["changes", "core"] + ($optional | keys)) as $known
    | ($known - ($needs | keys) | map("\(.): the gate does not wait for it")),
      ($needs | to_entries | map(
        select(.value.result != "success")
        | select((
            .value.result == "skipped"
            and $optional[.key] != null
            and all($optional[.key][]; $chosen[.] == "false")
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
    "changes": {"result": "success", "outputs": {"shell": "true", "web": "true", "app": "true", "native": "true"}},
    "core": {"result": "success"}, "app-core": {"result": "success"}, "desktop": {"result": "success"}, "shell": {"result": "success"},
    "web": {"result": "success"}, "windows-native": {"result": "success"},
    "arm64-native": {"result": "success"}, "macos-native": {"result": "success"}, "doctor": {"result": "success"}}'
  check() { # $1 = pass|red, $2 = what it is, $3 = jq change to the all-green results
    local got=red
    if gate "$(jq "$3" <<<"$all")" >/dev/null 2>&1; then got=pass; fi
    if [ "$got" = "$1" ]; then echo "ok   $2: $got"; else echo "FAIL $2: $got, not $1"; bad=1; fi
  }
  local skip_web='.changes.outputs.web = "false" | .web.result = "skipped"'
  check pass "all green" '.'
  check pass "the web is not needed" "$skip_web"
  check pass "neither shell nor web" "$skip_web"' | .changes.outputs.shell = "false" | .shell.result = "skipped" | .doctor.result = "skipped"'
  check pass "a job that was not needed ran and passed" '.changes.outputs.web = "false"'
  check red "a needed job was skipped" '.web.result = "skipped"'
  check red "doctor was skipped though the shell changed" "$skip_web"' | .doctor.result = "skipped"'
  check red "a job that was not needed ran and failed" '.changes.outputs.web = "false" | .web.result = "failure"'
  check red "the core was skipped" '.core.result = "skipped"'
  check red "the selection said nothing" '.changes.outputs = {} | .web.result = "skipped"'
  check red "the selection failed, so all was skipped" 'map_values(.result = "skipped") | .changes = {"result": "failure", "outputs": {}} | .core.result = "success"'
  check red "a job is missing from needs" 'del(.["app-core"])'
  check red "a job without a rule was skipped" '.newcomer.result = "skipped"'
  local job result
  for job in changes core app-core desktop shell web windows-native arm64-native macos-native doctor; do
    for result in failure cancelled; do check red "$job: $result" ".[\"$job\"].result = \"$result\""; done
  done
  if gate "" >/dev/null 2>&1; then echo "FAIL no results at all passed"; bad=1; fi
  if gate "not json" >/dev/null 2>&1; then echo "FAIL unreadable results passed"; bad=1; fi
  return "$bad"
}

if [ "${1:-}" = "--self-test" ]; then self_test; else gate "${NEEDS:?}"; fi
