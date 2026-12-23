#!/usr/bin/env bash
# Which jobs of `ci.yml` does this change need?
#
# It reads the changed files, one on a line, and prints `<job>=true|false` for
# each answer that the jobs ask for. A job is left out only when every changed
# file is known not to matter to it, so a new kind of file runs everything, and
# so does a list that is empty. After a merge everything runs in any case.
#
# `select.sh --self-test` proves that, and the job that uses it runs it first.
set -euo pipefail

docs='^(docs|apps/docs|core/docs|\.github/ISSUE_TEMPLATE)/|^core/README\.md$|^[^/]+\.md$|^(LICENSE|CODEOWNERS|\.gitignore|\.gitattributes)$'
page='^(src|packages|public|e2e|e2e-native|scripts/oj)/|^(index\.html|vercel\.json|package\.json|bun\.lock|bunfig\.toml)$|^tsconfig[^/]*$|^[^/]+\.config\.ts$'
shell='^src-tauri/|^(Cargo\.toml|Cargo\.lock|clippy\.toml)$'
engine='^core/'
taught='^core/docs/kinds\.md$' # a test runs the programs it shows
start='^core/examples/' # the desktop shell carries the patch a new set starts with

choose() { # $1 = the changed files
  answer() { # $1 = its name, $2 = the files that do not matter to it, $3 = those among them that do
    if [ -z "$files" ] || grep -qvE "$2" <<<"$files" || { [ -n "${3:-}" ] && grep -qE "$3" <<<"$files"; }; then
      echo "$1=true"
    else
      echo "$1=false"
    fi
  }
  local files="$1"
  answer core "$docs|$page|$shell" "$taught" # the engine's own checks
  answer shell "$docs|$page|$engine" "$start" # the desktop shell's own checks
  answer native "$docs|$page" # both, on Windows, macOS and arm64
  answer app "$docs" # the page and the desktop app on a real engine
}

self_test() {
  local bad=0
  check() { # $1 = the files, $2 = the jobs they need
    local got
    got="$(choose "$1" | sed -n 's/=true$//p' | tr '\n' ' ')"
    if [ "$got" = "${2:+$2 }" ]; then echo "ok   ${1//$'\n'/, }: ${got:-none}"; else echo "FAIL ${1//$'\n'/, }: ${got:-none}, not ${2:-none}"; bad=1; fi
  }
  check 'docs/BOUNDARY.md' ''
  check $'README.md\napps/docs/src/content/docs/index.mdx' ''
  check 'src/App.tsx' 'app'
  check $'src/App.tsx\npackages/oj-ui/src/Port/Port.tsx\ne2e/core-web.spec.ts\nDESIGN.md' 'app'
  check $'package.json\nbun.lock\ntsconfig.app.json\nvite.config.ts' 'app'
  check 'core/oj/src/serve.rs' 'core native app'
  check $'core/README.md\ncore/docs/live.md' ''
  check 'core/docs/kinds.md' 'core'
  check 'core/kinds/audio.gain/README.md' 'core native app'
  check 'core/examples/start.oj' 'core shell native app'
  check 'e2e-native/core-mode.test.ts' 'app'
  check 'src-tauri/src/lib.rs' 'shell native app'
  check $'src/App.tsx\ncore/kinds/audio.gain/kind.rs' 'core native app'
  check $'Cargo.lock\ncore/Cargo.lock' 'core shell native app'
  check '.github/workflows/ci.yml' 'core shell native app'
  check 'scripts/ci/gate.sh' 'core shell native app'
  check 'scripts/build-core-web.ts' 'core shell native app'
  check 'rust-toolchain.toml' 'core shell native app'
  check $'docs/BOUNDARY.md\nsomething/new.xyz' 'core shell native app'
  check 'srcery/new.ts' 'core shell native app'
  check '' 'core shell native app'
  return "$bad"
}

if [ "${1:-}" = "--self-test" ]; then self_test; else choose "$(cat)"; fi
