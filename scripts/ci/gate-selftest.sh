#!/usr/bin/env bash
# Adversarial self-test for the aggregate-gate predicate (plan §1.3 must-fix):
# prove the gate red-walls on failure/cancelled and only passes when every result
# is success/skipped. Run locally and as a CI job feeding the gate, so a
# regression in gate-eval.sh fails the merge instead of silently passing.
#
# NOTE: deliberately NO `set -e` — we invoke a script that exits non-zero on
# purpose and must capture its code rather than abort.
here="$(cd "$(dirname "$0")" && pwd)"
fail=0

check() { # $1=results input  $2=expected exit code  $3=description
  if bash "$here/gate-eval.sh" "$1" >/dev/null 2>&1; then got=0; else got=$?; fi
  if [ "$got" != "$2" ]; then
    echo "FAIL [$3]: input='$1' expected exit $2, got $got"
    fail=1
  else
    echo "ok   [$3]: '$1' -> exit $2"
  fi
}

check_strict() { # $1=results input  $2=expected exit code  $3=description
  if bash "$here/gate-eval.sh" --strict-success "$1" >/dev/null 2>&1; then got=0; else got=$?; fi
  if [ "$got" != "$2" ]; then
    echo "FAIL [$3]: input='$1' expected exit $2, got $got"
    fail=1
  else
    echo "ok   [$3]: '$1' -> exit $2"
  fi
}

# Passing shapes: everything success, or a legitimately-conditional skip.
check "success,success,success" 0 "all green"
check "success,skipped,success" 0 "a conditional job skipped"
check "skipped,skipped"         0 "all skipped"
check ""                        0 "no needs"

# Red-wall shapes: any failure or cancellation anywhere in the list.
check "success,failure,success"   1 "a job failed (middle)"
check "failure,success,success"   1 "a job failed (first)"
check "success,success,failure"   1 "a job failed (last)"
check "success,cancelled,success" 1 "a job was cancelled"
check "failure"                   1 "single failure"
check "cancelled"                 1 "single cancellation"
check "timed_out"                 1 "single timeout"
check "neutral"                   1 "unexpected terminal result"

# Adversarial: a job that was skipped because an upstream errored shows up with a
# failure/cancelled in the chain — must NOT pass as "success-or-skipped".
check "success,failure,skipped"   1 "skip-due-to-error still red-walls"

# The live watcher uses strict mode for the selected jobs: a selected leg must
# complete successfully, never merely skip.
check_strict "success,success" 0 "strict all green"
check_strict "success,skipped" 1 "strict selected skip is red"

# The watcher's expected-job list: always-required jobs plus the selection. A
# stub `gh` serves the run's jobs, so no network is needed. The watcher must
# fail when a required job fails, is cancelled, skipped or missing, when the
# selection cannot be read or is empty, when the API errors, and when it
# expects nothing at all.
stub="$(mktemp -d)"
trap 'rm -rf "$stub"' EXIT
cat > "$stub/gh" <<'STUB'
#!/usr/bin/env bash
[ -z "${STUB_GH_FAIL:-}" ] || { echo "HTTP 502" >&2; exit 1; }
printf '%s\n' "$STUB_JOBS_JSON"
STUB
chmod +x "$stub/gh"
printf 'Affected selection\nWeb (control plane)\n' > "$stub/selection.txt"
: > "$stub/empty.txt"

jobs_json() { # pairs of "name=conclusion"; conclusion "-" means still running
  local out="" pair name conclusion
  for pair in "$@"; do
    name="${pair%=*}"
    conclusion="${pair##*=}"
    if [ "$conclusion" = "-" ]; then
      out="$out{\"name\":\"$name\",\"status\":\"in_progress\",\"conclusion\":null},"
    else
      out="$out{\"name\":\"$name\",\"status\":\"completed\",\"conclusion\":\"$conclusion\"},"
    fi
  done
  printf '{"jobs":[%s]}' "${out%,}"
}

check_watch() { # $1=expected exit  $2=description  $3=required jobs  $4=selection file  $5=jobs json  [$6=gh fails]
  if env PATH="$stub:$PATH" GITHUB_REPOSITORY=o/r GITHUB_RUN_ID=1 GH_TOKEN=x \
    GITHUB_STEP_SUMMARY= GATE_WATCH_POLL_SECONDS=0 GATE_WATCH_TIMEOUT_SECONDS=0 \
    GATE_WATCH_SELECTION_ARTIFACT= GATE_WATCH_REQUIRED_JOBS="$3" \
    GATE_WATCH_SELECTION_FILE="$4" STUB_JOBS_JSON="$5" STUB_GH_FAIL="${6:-}" \
    bash "$here/gate-watch.sh" >/dev/null 2>&1; then got=0; else got=$?; fi
  if [ "$got" != "$1" ]; then
    echo "FAIL [watch: $2]: expected exit $1, got $got"
    fail=1
  else
    echo "ok   [watch: $2] -> exit $1"
  fi
}

core="Core (new foundation)"
green="$(jobs_json "Affected selection=success" "Web (control plane)=success" "$core=success")"
check_watch 0 "required + selection all green" "$core" "$stub/selection.txt" "$green"
check_watch 0 "required only (no selection), green" "$core" "" "$(jobs_json "$core=success")"
check_watch 1 "required job failed" "$core" "$stub/selection.txt" \
  "$(jobs_json "Affected selection=success" "Web (control plane)=success" "$core=failure")"
check_watch 1 "required job cancelled" "$core" "" "$(jobs_json "$core=cancelled")"
check_watch 1 "required job skipped" "$core" "" "$(jobs_json "$core=skipped")"
check_watch 1 "required job missing" "$core" "" "$(jobs_json "Affected selection=success")"
check_watch 1 "required job still running at timeout" "$core" "" "$(jobs_json "$core=-")"
check_watch 1 "selected job failed, required green" "$core" "$stub/selection.txt" \
  "$(jobs_json "Affected selection=success" "Web (control plane)=failure" "$core=success")"
check_watch 1 "selection unreadable, required green" "$core" "$stub/missing.txt" "$green"
check_watch 1 "selection empty, required green" "$core" "$stub/empty.txt" "$green"
check_watch 1 "jobs API errors (e.g. 502)" "$core" "$stub/selection.txt" "$green" 1
check_watch 1 "nothing expected at all" "" "" "$green"

if [ "$fail" -ne 0 ]; then
  echo "::error::gate self-test FAILED — gate-eval.sh or gate-watch.sh does not red-wall correctly"
  exit 1
fi
echo "gate self-test passed: red-walls on failure/cancelled/skip/missing and on a broken selection."
