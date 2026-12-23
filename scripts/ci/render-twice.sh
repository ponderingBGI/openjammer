#!/usr/bin/env bash
# Build the engine and render one example twice: both renders must be the same
# bytes, and not silent. Needs no sound device. For the systems where CI does not
# run core/'s whole test suite (Windows, macOS, Linux on arm64).
set -euo pipefail
cd "$(dirname "$0")/../../core"

out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT

cargo build -p oj
for take in a b; do
  cargo run -q -p oj -- render examples/wobble.oj --seconds 2 --rate 48000 --out "$out/$take.wav" 2>&1 | tee "$out/$take.txt"
done

if ! cmp "$out/a.wav" "$out/b.wav"; then
  echo "::error::two renders of the same patch differ"
  exit 1
fi
if ! grep -qE 'peak 0\.[0-9]*[1-9]' "$out/a.txt"; then
  echo "::error::the render is silent, or its report changed (no 'peak 0.x' above zero)"
  exit 1
fi
echo "render gate: two renders, the same bytes, not silent"
