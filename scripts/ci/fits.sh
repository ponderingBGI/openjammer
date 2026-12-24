#!/usr/bin/env bash
# Does a pull request still fit the newest canari? Run it right before merging:
#
#   scripts/ci/fits.sh 396
#
# A pull request's checks ran on it joined with the canari of its last push.
# When something else was merged since, each can be green and the two together
# not build: on 2026-12-24 that stopped every check for 18 minutes. GitHub's
# merge queue, which would test them together, is for organizations only.
#
# It joins the two in a folder of its own, so the one you work in is not
# touched, and checks what takes seconds: that they join, the types, the lint,
# and, where both sides changed the core, that it compiles and that clippy has
# nothing to say, as in ci.yml. It merges nothing.
set -euo pipefail

number=${1:-}
[[ $number =~ ^[0-9]+$ ]] || { echo "usage: scripts/ci/fits.sh <pull request number>" >&2; exit 2; }
root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
cd "$root"

git fetch --quiet origin "+refs/heads/canari:refs/fits/canari" "+refs/pull/$number/head:refs/fits/$number"
canari=$(git rev-parse refs/fits/canari)
head=$(git rev-parse "refs/fits/$number")
base=$(git merge-base "$canari" "$head")

folder=$(mktemp -d "${TMPDIR:-/tmp}/oj-fits-XXXXXX")
tidy() {
  cd "$root"
  git worktree remove --force "$folder/tree" 2>/dev/null || true
  rmdir "$folder" 2>/dev/null || true
  git update-ref -d "refs/fits/$number"
  git update-ref -d refs/fits/canari
}
trap tidy EXIT

no() { echo "#$number does not fit canari ${canari:0:8}: $1" >&2; exit 1; }

git worktree add --quiet --detach "$folder/tree" "$canari"
cd "$folder/tree"
git -c user.name=fits -c user.email=fits@localhost merge --quiet --no-ff --no-verify -m "fits" "$head" ||
  no "they do not join. Join canari into it and push."

# An older Bun has no `lint` of its own: it runs the package's script of that
# name, which calls itself, and says that all is well.
wanted=$(sed -n 's/.*"packageManager": "bun@\([^"]*\)".*/\1/p' package.json)
found=$(bun --version 2>/dev/null) || found=
[[ -n $wanted && -n $found && $(printf '%s\n' "$wanted" "$found" | sort -V | head -n 1) == "$wanted" ]] ||
  { echo "#$number was not checked: this needs Bun ${wanted:-of a version package.json names}, and the first on the PATH is ${found:-missing}" >&2; exit 2; }

bun install --frozen-lockfile --silent || no "its packages do not install"
bun run typecheck || no "a type error, above"
bun run lint || no "the lint, above"

core_changed() { ! git diff --quiet "$base" "$1" -- core; }
if core_changed "$canari" && core_changed "$head"; then
  (cd core && CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$root/core/target}" cargo clippy --quiet --workspace --all-targets -- -D warnings) ||
    no "the core does not compile, or clippy finds something, above"
fi

echo "#$number at $head fits canari ${canari:0:8}."
