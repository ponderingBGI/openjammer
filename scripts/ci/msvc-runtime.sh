#!/usr/bin/env bash
# Whether Windows programs start without Microsoft's C++ runtime installed: none
# of them may ask for its libraries. The build machine has them, so nothing
# else would notice (canari.85's engine, plugin host and video helper did ask).
#
#   scripts/ci/msvc-runtime.sh <program or folder>...
set -euo pipefail

# Listed first, so that a program that is not there stops this.
list="$(mktemp)"
trap 'rm -f "$list"' EXIT
find "$@" -type f -iname '*.exe' -print0 > "$list"

looked=0
bad=0
while IFS= read -r -d '' program; do
  looked=$((looked + 1))
  # The names of the libraries a program is linked to stand in it as plain text.
  asks="$(grep -aoiE '(vcruntime|msvcp|concrt|vcomp)[0-9_a-z]*\.dll' "$program" | sort -uf | paste -sd' ' || true)"
  if [ -n "$asks" ]; then
    echo "::error::$program asks for $asks, which a new Windows does not have"
    bad=$((bad + 1))
  fi
done < "$list"

if [ "$looked" -eq 0 ]; then
  echo "::error::no program found in: $*"
  exit 1
fi
echo "$looked programs looked at, $bad ask for Microsoft's C++ runtime"
[ "$bad" -eq 0 ]
