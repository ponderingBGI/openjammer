#!/usr/bin/env bash
# Every commit of a pull request carries a `Signed-off-by:` trailer (the
# Developer Certificate of Origin, .github/DCO and CONTRIBUTING.md). It keeps
# OpenJammer relicensable under later versions of the Plugin Exception without
# asking every contributor again (LICENSING.md §6).
#
# `sign-off.sh <base> <head>` looks at the commits between the two. A merge
# commit needs no sign-off.
set -euo pipefail

base="$1" head="$2" missing=0
commits="$(git rev-list --no-merges "$base..$head")"
for sha in $commits; do
  subject="$(git show -s --format='%s' "$sha")"
  if grep -qiE '^Signed-off-by: .+ <.+@.+>' <<<"$(git show -s --format='%B' "$sha")"; then
    echo "ok    $sha  $subject"
  else
    echo "::error::$sha is not signed off: $subject"
    missing=1
  fi
done
if [ "$missing" -ne 0 ]; then
  echo "Fix one commit:   git commit --amend -s && git push --force-with-lease"
  echo "Fix many commits: git rebase --signoff $base && git push --force-with-lease"
fi
exit "$missing"
