---
title: Development setup
description: Get the app and the engine running from source.
sidebar:
  order: 1
---

You need [Bun](https://bun.sh) and Rust. `bun run oj setup` finds what else the desktop app needs and asks before it installs it.

```sh
bun install

# In the browser
bun run build:core-web   # the engine for the page
bun dev                  # http://localhost:5173

# The desktop app
bun run oj setup         # once
bun native               # builds the engine and opens the app
```

## Tests

```sh
bun run lint
bun run typecheck
bun run test                        # the interface
cd core && cargo test --workspace   # the engine
```

## This site

`apps/docs` has a lockfile of its own:

```sh
cd apps/docs
bun install
bun run build
```

Pull requests go to `canari`. The rest is in [CONTRIBUTING.md](https://github.com/PonderingBGI/openjammer/blob/main/CONTRIBUTING.md).
