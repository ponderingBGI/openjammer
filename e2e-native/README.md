# Native end-to-end tests

- `core-mode.test.ts` drives the desktop app on the core through a small raw W3C
  WebDriver client (`webdriver.ts`). CI runs it in "App on the core".
- `n4-n5-hosting.test.ts` runs the plugin hosting tests of the two Cargo
  workspaces. It needs no display.

```sh
(cd core && cargo build -p oj -p oj-plughost)
bun run build
mkdir -p src-tauri/binaries
cargo build -p oj-tauri --features custom-protocol
OJ_NATIVE_E2E_RUN=1 xvfb-run -a bun test e2e-native/core-mode.test.ts
```

Linux requires `tauri-driver`, `WebKitWebDriver` (usually `webkit2gtk-driver`) and a
display such as `xvfb-run`. `tauri-driver` does not require a Tauri Cargo feature or a
`tauri.conf.json` change: it launches the normal application binary supplied in the
`tauri:options.application` capability.
