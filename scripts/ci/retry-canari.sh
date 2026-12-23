#!/usr/bin/env bash
# Start the canari release again when GitHub had no machine for one of its jobs.
#
# A release is published only when every platform is built. GitHub cancels a job
# that waited too long for a machine (most often a Mac), and without this the
# release waits for the next push. A job that did run and failed is a real
# failure: that one is not tried again.
set -euo pipefail

repo=${GITHUB_REPOSITORY:?}
run=${RUN_ID:?}
sha=${RUN_SHA:?}
limit=${RETRY_LIMIT:-6}

# Jobs that ended badly: those no machine took, and the others. The `skipped`
# ones, and this one (it has no conclusion yet), count for neither.
read -r waited failed < <(gh api "repos/$repo/actions/runs/$run/jobs?per_page=100" --jq '
  [.jobs[] | select(.conclusion != null and .conclusion != "success" and .conclusion != "skipped")]
  | [([.[] | select(.conclusion == "cancelled" and (.runner_id // 0) == 0)] | length), length]
  | "\(.[0]) \(.[1] - .[0])"')

if (( failed > 0 )); then echo "$failed job(s) ran and failed: not trying again."; exit 0; fi
if (( waited == 0 )); then echo "No job was left without a machine."; exit 0; fi

head=$(gh api "repos/$repo/commits/canari" --jq .sha)
if [[ "$head" != "$sha" ]]; then echo "canari has moved on: its own release is on the way."; exit 0; fi

tries=$(gh api "repos/$repo/actions/workflows/canary.yml/runs?head_sha=$sha&per_page=100" --jq .total_count)
if (( tries >= limit )); then echo "::warning::No machine in $tries tries: canari waits for the next push."; exit 0; fi

echo "$waited job(s) got no machine, try $tries of $limit: starting again."
if [[ -n "${DRY_RUN:-}" ]]; then exit 0; fi
gh api -X POST "repos/$repo/actions/workflows/canary.yml/dispatches" -f ref=canari
