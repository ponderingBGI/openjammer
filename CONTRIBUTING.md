# Contributing to OpenJammer

Thank you for your interest in contributing to OpenJammer! This document provides guidelines for contributing to the project.

> **Read first:** [PRODUCT.md](PRODUCT.md) (who plays this and why), [DESIGN.md](DESIGN.md) (how
> it looks) and [AGENTS.md](AGENTS.md) (how we work).

## Development Setup

### In the browser

You need [Bun](https://bun.sh), and Rust for the engine (`rust-toolchain.toml` names the version and the WebAssembly target).

```bash
git clone https://github.com/YOUR_USERNAME/openjammer.git
cd openjammer
bun install               # also turns on the git hooks
bun run build:core-web    # builds the engine for the page; again when core/ changes
bun dev                   # http://localhost:5173
```

Without the engine the page opens and says `No engine`.

### Native desktop (Tauri)

```bash
bun run oj setup   # once: finds what is missing and asks before it installs it
bun native         # builds the engine and opens the app
```

An edit in `src/` shows at once. An edit in `src-tauri/` builds and opens the app again. An edit in `core/` needs `bun native` started again. Ctrl+C stops everything.

`oj setup` looks for Rust and, on Windows, the C++ build tools and WebView2; on macOS, the Xcode command-line tools; on Linux, WebKitGTK 4.1 and the ALSA headers with the rest of Tauri's libraries. `--dry-run` only shows the plan. `--wasm` adds the WebAssembly target.

`bun native` hosts CLAP plugins. `bun native --all` adds VST3 and AU; it needs CMake, and its first build takes minutes. `OJ_DEV_SKIP_PI=1` leaves out the agent.

### The engine alone

```bash
cd core
cargo build --release
./target/release/oj render examples/wobble.oj --seconds 4 --out wobble.wav
```

More: [core/README.md](core/README.md).

### Design system

The look lives in two workspace packages, not in the app:

- **Tokens** (color, spacing, radius, type) are authored as DTCG JSON in
  `packages/oj-tokens/tokens` and compiled with `bun run tokens`.
- **Components** live in `packages/oj-ui`; preview them in isolation with `bun run ladle`.

Token and component changes target the **`canari`** branch like any other contribution.

> **Fork PRs:** run `bun run tokens` and commit the result. CI auto-rebuilds the token
> artifacts on same-repo PRs, but it can't push to forks — so a fork PR with stale generated
> files fails. Running it locally and committing the output keeps the PR green.

## Project Structure

`core/` is the engine, `src/` the interface, `src-tauri/` the desktop app, `packages/` the design tokens and components. The full list: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#where-things-are).

## How to Contribute

### Reporting Bugs
- Check if the issue already exists in GitHub Issues
- Include browser version, OS, and steps to reproduce
- For audio issues, include your audio interface details

### Suggesting Features
- Open a GitHub Issue with the "enhancement" label
- Describe the use case and how it benefits live performance
- Consider how it fits with the node-based paradigm

### Pull Request Process

> **Target `canari`, not `main`.** `canari` is the integration branch — open every
> PR against it. GitHub still defaults the base to `main`, so change it when you open
> the PR. `main` is the stable release branch, advanced only by promoting
> `canari` → `main` (a maintainer merge commit). Each merge into `canari` can build a
> numbered canari prerelease such as `v0.0.2-canari.1`.

1. **Fork the repository** and create a feature branch
   ```bash
   git checkout -b feat/your-feature-name
   ```

2. **Make your changes**
   - Write clean, commented code
   - Follow existing code style
   - Test thoroughly, especially audio functionality

3. **Test audio behavior**
   - Test with keyboard input
   - Test with USB audio interface if applicable
   - Ensure no audio dropouts or glitches
   - Verify low-latency performance

4. **Commit your changes**
   ```bash
   git commit -m "feat: add amazing feature"
   ```
   `bun install` enables repo-local hooks that append the required DCO `Signed-off-by`
   trailer automatically from your local Git identity. If hooks are disabled, use
   `git commit -s -m "feat: add amazing feature"` or run `bun run setup:hooks`.

   Use conventional commit messages:
   - `feat:` for new features
   - `fix:` for bug fixes
   - `docs:` for documentation
   - `refactor:` for code improvements
   - `perf:` for performance improvements

5. **Push and create a Pull Request**
   ```bash
   git push origin feat/your-feature-name
   ```
   - Include screenshots or GIFs of visual changes
   - Describe what you changed and why
   - Reference any related issues

## Code Guidelines

### React Components
- Use functional components with hooks
- Keep components focused and single-purpose
- Extract reusable logic into custom hooks

### Sound
- Sound is worked out in the engine only. The interface sends edits and requests and shows what the engine says.
- A new sound or effect is a kind. A kind makes no memory, takes no lock and reaches nothing outside itself; the sandbox sees to it.
- Test with sound playing, at more than one sample rate.

### State Management
- Use Zustand for global state
- Keep state minimal and normalized
- Document store slices with comments

### Styling
- Use the oj-tokens CSS variables and oj-ui components (no Tailwind in this project)
- Follow [DESIGN.md](DESIGN.md)
- Ensure responsive design (laptop-first)

## Testing

```bash
bun run lint
bun run test:run                  # the interface
bun run test:cli                  # scripts/oj
cd core && cargo test --workspace # the engine
```

Before submitting a PR:
- [ ] Test on Chrome (primary target browser)
- [ ] Play from the computer's keys
- [ ] Test audio playback without glitches
- [ ] Verify nodes connect/disconnect properly
- [ ] Test undo/redo functionality
- [ ] Check console for errors/warnings

## Adding New Node Types

Write a kind: a folder in `core/kinds/` with `kind.oj` (its ports), `kind.rs` (its code) and `README.md`. [core/README.md, "A kind"](core/README.md#a-kind) shows each. Then:

```bash
cd core
cargo run -p oj -- check my-patch.oj
cargo run -p oj -- render my-patch.oj --seconds 2 --out out.wav
```

The canvas draws a card for it from its ports. For more than that, see [docs/node-standards.md](docs/node-standards.md).

## Performance Considerations

- In a page the engine runs on the audio thread, so a slow request is heard. Keep requests small.
- Minimize re-renders in canvas components
- Use React.memo for expensive components
- Profile with Chrome DevTools Performance tab

## Browser Compatibility

Primary target: **Chrome/Edge (Chromium) 110+**

We use:
- AudioWorklet and WebAssembly for the engine
- OPFS (the browser's own file store) for projects
- Service Workers for offline functionality

## Community

- Be respectful and constructive in discussions
- Help others in GitHub Issues when possible
- Share your workflows and creative uses

## License & sign-off (the contributor agreement)

OpenJammer is **AGPL-3.0-only WITH the OpenJammer Plugin Exception** ([LICENSE](LICENSE) +
[LICENSE-EXCEPTION.md](LICENSE-EXCEPTION.md)). Two lightweight things are asked of every contribution.

**1. The grant.** By contributing, you agree:

> By contributing you certify the Developer Certificate of Origin (DCO 1.1, see [.github/DCO](.github/DCO))
> and agree your contributions are licensed under **AGPL-3.0-only WITH the OpenJammer Plugin Exception**
> ([LICENSE](LICENSE) + [LICENSE-EXCEPTION.md](LICENSE-EXCEPTION.md)), and you grant the project steward
> permission to license your contribution under that Exception and under **future versions of that
> Exception** adopted by the steward.

The "future versions" clause lets a revised Exception ship without chasing every contributor for consent.
It grants the steward **no** right to take the project proprietary — it is relicensing latitude for the
Exception only. (Why this matters: [LICENSING.md](LICENSING.md) §6.)

**2. Sign your work (DCO).** Every commit needs a `Signed-off-by` trailer:

```text
Signed-off-by: Your Name <your@email>
```

`bun install` enables repo-local Git hooks (`core.hooksPath=.githooks`) that add this trailer
automatically from your local `git user.name` / `git user.email`; run `bun run setup:hooks` if you
need to re-enable them. You can also add it explicitly with `git commit -s -m "feat: add amazing
feature"`.

This certifies you wrote the patch or otherwise have the right to submit it under the license above —
including **AI-assisted** work, so long as you have the right to contribute it. A cheap local pre-push
hook catches missing trailers before CI, and the CI check
([.github/workflows/dco.yml](.github/workflows/dco.yml)) remains the final guard; fix failures with
`git commit --amend -s` (or `git rebase --signoff` for several commits).

---

**Questions?** Open a GitHub Issue or discussion. We're happy to help!
