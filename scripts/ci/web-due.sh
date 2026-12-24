#!/usr/bin/env bash
# Says whether canari's web version is due, and which commit: the newest one
# whose CI passed. Vercel's free plan counts 100 deployments in 24 hours: the
# first 50 go up at once, after that one every half hour, which are 48 at
# most. What is deployed is in the repository's own list of deployments
# (deploy-web.yml writes it there after each one).
#
#   GITHUB_REPOSITORY=owner/name GH_TOKEN=... scripts/ci/web-due.sh
#
# Prints `due <commit>` or `wait <reason>`.
set -euo pipefail

repo="repos/$GITHUB_REPOSITORY"
at_once=50
minutes=30

newest="$(gh api "$repo/actions/workflows/ci.yml/runs?branch=canari&event=push&status=success&per_page=1" --jq '.workflow_runs[0].head_sha // ""')"
[ -n "$newest" ] || { echo "wait CI has not passed on canari yet."; exit 0; }

# The last one, how many minutes ago it was, and how many there were in 24 hours.
deployed="$(gh api "$repo/deployments?environment=canari-web&per_page=$at_once" --jq 'map((now - (.created_at | fromdate)) / 60) as $ago | .[0] // empty | "\(.sha) \($ago[0] | floor) \($ago | map(select(. < 1440)) | length)"')"
[ -n "$deployed" ] || { echo "due $newest"; exit 0; }
read -r last since today <<< "$deployed"

# Ahead only: a run by hand may have put a newer commit there, and nothing goes back to an older one.
ahead="$(gh api "$repo/compare/$last...$newest" --jq .status)"
if [ "$ahead" = identical ]; then
  echo "wait $newest is deployed already."
elif [ "$ahead" = behind ]; then
  echo "wait $last is deployed, and newer than $newest."
elif [ "$today" -ge "$at_once" ] && [ "$since" -lt "$minutes" ]; then
  echo "wait $today deployments in 24 hours, the last $since minutes ago. $newest goes up when it is $minutes."
else
  echo "due $newest"
fi
