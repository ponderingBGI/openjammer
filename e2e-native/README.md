# The desktop app, end to end

`core-mode.test.ts` drives the real app through a small raw W3C WebDriver client
(`webdriver.ts`; only Bun and `tauri-driver` are needed). It checks that the app
serves a patch, that a crashed engine is started again and the page follows it, that
a first run makes the default project, and that no engine outlives the app.

```sh
(cd core && cargo build -p oj -p oj-plughost)
OJ_DEV_SKIP_PI=1 bun run build
mkdir -p src-tauri/binaries
cargo build -p oj-tauri --features custom-protocol
OJ_NATIVE_E2E_RUN=1 xvfb-run -a bun test e2e-native/core-mode.test.ts
```

Linux only. It needs `WebKitWebDriver` (usually the package `webkit2gtk-driver`) and a
display such as `xvfb-run`. CI runs it in the job "App on the core".
