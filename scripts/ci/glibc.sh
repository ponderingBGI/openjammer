#!/usr/bin/env bash
# Whether everything the Linux installers carry starts on the oldest system we
# support: no program and no library in them may ask for a newer glibc than
# the one given. A program asks for the glibc of the machine it was linked on,
# so a newer build machine shuts out every older system without a word: it
# happened when `ubuntu-latest` became Ubuntu 26.04 (2026-12-23).
#
#   scripts/ci/glibc.sh 2.39 <folder, .deb, .AppImage or program>...
set -euo pipefail

limit="$1"
shift
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# Unpack each package beside the others; a folder is looked through for both.
n=0
unpack() {
  n=$((n + 1))
  local into="$work/$n-$(basename "$1")"
  mkdir "$into"
  case "$1" in
    *.deb) dpkg-deb -x "$1" "$into" ;;
    *.AppImage)
      cp "$1" "$into/run" && chmod +x "$into/run"
      (cd "$into" && ./run --appimage-extract >/dev/null && rm run)
      ;;
    *) cp "$1" "$into/" ;;
  esac
}
for given in "$@"; do
  if [ -d "$given" ]; then
    while IFS= read -r -d '' package; do unpack "$package"; done \
      < <(find "$given" -type f \( -name '*.deb' -o -name '*.AppImage' \) -print0)
  else
    unpack "$given"
  fi
done

looked=0
bad=0
while IFS= read -r -d '' file; do
  [ "$(head -c 4 "$file" | tr -d '\0')" = $'\x7fELF' ] || continue
  looked=$((looked + 1))
  # The newest glibc version among the symbols it takes from elsewhere.
  newest="$(readelf --wide --version-info "$file" 2>/dev/null \
    | sed -n '/version_r/,$p' | grep -oE 'GLIBC_[0-9.]+' | cut -d_ -f2 | sort -uV | tail -1 || true)"
  [ -n "$newest" ] || continue
  if [ "$(printf '%s\n%s\n' "$limit" "$newest" | sort -V | tail -1)" != "$limit" ]; then
    echo "::error::${file#"$work"/} asks for glibc $newest, and the oldest system we support has $limit"
    bad=$((bad + 1))
  fi
done < <(find "$work" -type f -size +3c -print0)

if [ "$looked" -eq 0 ]; then
  echo "::error::no program found in: $*"
  exit 1
fi
echo "$looked programs and libraries looked at, $bad ask for a glibc newer than $limit"
[ "$bad" -eq 0 ]
