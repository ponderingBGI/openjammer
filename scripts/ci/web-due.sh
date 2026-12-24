#!/usr/bin/env bash
# Says whether canari's web version is due, and which commit: the newest one
# whose CI passed, at most every half hour. Vercel's free plan counts 100
# deployments in 24 hours, so not every merge can have its own. What is
# deployed is in the repository's own list of deployments (deploy-web.yml
# writes it there after each one).
#
#   GITHUB_REPOSITORY=owner/name GH_TOKEN=... scripts/ci/web-due.sh
#
# Prints `due <commit>` or `wait <reason>`.
set -euo pipefail

repo="repos/$GITHUB_REPOSITORY"
minutes=30

newest="$(gh api "$repo/actions/workflows/ci.yml/runs?branch=canari&event=push&status=success&per_page=1" --jq '.workflow_runs[0].head_sha // ""')"
[ -n "$newest" ] || { echo "wait CI has not passed on canari yet."; exit 0; }

deployed="$(gh api "$repo/deployments?environment=canari-web&per_page=1" --jq '.[0] // empty | "\(.sha) \((now - (.created_at | fromdate)) / 60 | floor)"')"
[ -n "$deployed" ] || { echo "due $newest"; exit 0; }
read -r last since <<< "$deployed"

# Ahead only: a run by hand may have put a newer commit there, and nothing goes back to an older one.
ahead="$(gh api "$repo/compare/$last...$newest" --jq .status)"
if [ "$ahead" = identical ]; then
  echo "wait $newest is deployed already."
elif [ "$ahead" = behind ]; then
  echo "wait $last is deployed, and newer than $newest."
elif [ "$since" -lt "$minutes" ]; then
  echo "wait The last deployment was $since minutes ago. $newest goes up when it is $minutes."
else
  echo "due $newest"
fi
