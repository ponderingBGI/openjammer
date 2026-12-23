# justfile — the ONE command surface. CI workflows AND lefthook both call these
# recipes; no merge-gating command is ever encoded twice.

# The maintainer's primary box is Windows 11 / PowerShell. Without this, `just`
# defaults to `sh` (absent on a fresh Windows dev box) and every recipe fails.
set windows-shell := ['powershell.exe', '-NoLogo', '-Command']

# Default: list available recipes.
default:
    @just --list

# ── Desktop shell (src-tauri/, the root Cargo workspace) ───────────────────────
# `clippy` and `test` need the folder src-tauri/binaries (the Pi runtime, made by
# `bun run build:pi-runtime`; an empty one is enough here).
fmt:
    cargo fmt --all -- --check

clippy:
    cargo clippy --workspace --all-targets -- -D warnings

test:
    cargo test --workspace

# ── Supply chain / licensing ───────────────────────────────────────────────────
# License/bans/sources gate — the SAME command the required supply-chain.yml runs.
# Needs cargo-deny: `cargo install --locked cargo-deny`.
deny:
    cargo deny --all-features check bans licenses sources

# Generate the Part-A third-party Rust notice bundle (THIRD-PARTY-RUST.html) for the
# installer payload, via cargo-about + about.toml/about.hbs. See THIRD-PARTY-LICENSES.md.
# Needs cargo-about: `cargo install --locked cargo-about`.
licenses:
    cargo about generate about.hbs > THIRD-PARTY-RUST.html

# ── Web control plane ────────────────────────────────────────────────────────
# Mirrors the verified ci.yml `web` job: frozen install, typecheck, lint, test, build.
web:
    bun install --frozen-lockfile
    bunx tsc --noEmit -p tsconfig.app.json
    bun run lint
    bun run test:run
    bun run build

# ── The engine (core/, its own Cargo workspace) ──────────────────────────────────
# Format, lint and test the engine. Its tests compile kinds to
# WebAssembly, so the wasm32-unknown-unknown target must be installed.
core:
    cd core && cargo fmt --all -- --check
    cd core && cargo clippy --workspace --all-targets -- -D warnings
    cd core && cargo test --workspace
    cd core && cargo clippy -p oj-hosting --all-targets -- -D warnings
    cd core && cargo test -p oj-hosting

# ── Aggregates (dependency form: run in listed order) ──────────────────────────
shell: fmt clippy test

ci: shell web core

# ── Local fast-feedback entry point (Layer 2) ──────────────────────────────────
# Shells to the merged `oj` Bun CLI, which DECIDES which recipes to run
# (cache hits + affected-selection) — it never re-encodes a command.
preflight *ARGS:
    bun scripts/oj/index.ts preflight {{ARGS}}

# ── Native dev loops ───────────────────────────────────────────────────────────
# The one-command native loop: Vite HMR + the desktop app with the core's engine
# in one terminal, unified logs, clean Ctrl+C. `oj dev` delegates lifecycle +
# teardown to the Tauri CLI (the edge we don't own), so this stays a thin shell.
dev *ARGS:
    bun scripts/oj/index.ts dev {{ARGS}}
