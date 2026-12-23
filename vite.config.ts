import { defineConfig, type Plugin, type Connect } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
// wasm-bindgen libraries (e.g. loro-crdt, the collab CRDT) import their `.wasm`
// via the ESM-integration proposal, which Vite's dev server can't transform on
// its own ("ESM integration proposal for Wasm is not supported"). These two
// plugins add that support (+ the top-level-await wasm-bindgen emits), so the
// app boots in `tauri dev` / `vite dev`. They are build-safe too.
import wasm from 'vite-plugin-wasm'
import topLevelAwait from 'vite-plugin-top-level-await'
import { createSocket, type RemoteInfo } from 'node:dgram'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

// Browserslist staleness: we pin `caniuse-lite` as a direct dependency and refresh
// it with `bunx update-browserslist-db@latest` (NEVER `npx` — bun-only rule), so the
// data is always the latest PUBLISHED version. Browserslist still prints a "browsers
// data is N months old" notice purely by comparing the newest browser-release date in
// that data (currently 2025-12-04, the freshest caniuse-lite ships) against the wall
// clock — there is nothing newer to install. That notice is a false-stale warning, not
// a real problem, so we opt into browserslist's own documented suppression knob. Set
// here (vite.config.ts is evaluated before any browserslist query in the build) so it
// holds identically on Windows/PowerShell and Linux CI without an inline env prefix or
// an extra cross-env dependency. To re-check freshness, run `bunx update-browserslist-db`
// and confirm the registry has no newer caniuse-lite before assuming this is still inert.
process.env.BROWSERSLIST_IGNORE_OLD_DATA ??= '1'

// App version SSOT: inline package.json's version as `__APP_VERSION__` at build
// time. The diagnostics snapshot + IssueReporter stamp every bug report with it,
// and the AI agent's `get_diagnostics` tool reports it — one source of truth.
const pkgVersion = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
).version as string

// The commit the build is made from, for the issue reporter's App part. The
// CI's own variable first, git second, nothing when neither is there.
function buildCommit(): string {
  const fromCi = process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.GITHUB_SHA
  if (fromCi) return fromCi.slice(0, 10)
  try {
    return execFileSync('git', ['rev-parse', '--short=10', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return ''
  }
}

// Serve the static /download page for BOTH `/download` and `/download/` in the
// dev + preview servers. Vite's SPA fallback otherwise serves the app shell for
// the extensionless `/download` (no trailing slash) — so the browser shows the
// welcome screen instead of the download page ("looks like a refresh"; only the
// trailing-slash form resolves to the directory index). We rewrite to the exact
// index.html path (NOT a redirect), so the browser URL is unchanged and Vite's
// static serve handles it with no directory-index ambiguity. Production (Vercel)
// is covered by the equivalent rewrite in vercel.json.
function serveDownloadPage(): Plugin {
  const rewrite: Connect.NextHandleFunction = (req, _res, next) => {
    const url = req.url || ''
    const q = url.indexOf('?')
    const path = q === -1 ? url : url.slice(0, q)
    if (path === '/download' || path === '/download/') {
      req.url = '/download/index.html' + (q === -1 ? '' : url.slice(q))
    }
    next()
  }
  return {
    name: 'oj-serve-download-page',
    configureServer(server) {
      server.middlewares.use(rewrite)
    },
    configurePreviewServer(server) {
      server.middlewares.use(rewrite)
    },
  }
}

// Browser-level offline emulation currently turns a service-worker navigation
// into an internal WebKit failure. For the PWA journey, simulate the stronger
// condition we actually care about: the installed origin is unreachable. The
// middleware is preview-only, opt-in, and scoped to the test context by an
// HttpOnly cookie, so parallel browser contexts remain unaffected.
function simulateE2EOriginOutage(): Plugin {
  return {
    name: 'oj-e2e-origin-outage',
    configurePreviewServer(server) {
      if (process.env.OJ_E2E_ORIGIN_OUTAGE !== '1') return
      server.middlewares.use((req, res, next) => {
        const offline = (req.headers.cookie ?? '')
          .split(';')
          .some((cookie) => cookie.trim() === 'oj_e2e_origin_outage=1')
        if (!offline) {
          next()
          return
        }
        res.statusCode = 503
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        res.setHeader('X-OpenJammer-E2E-Origin-Outage', '1')
        res.end('OpenJammer E2E origin outage')
      })
    },
  }
}

const STUN_BINDING_REQUEST = 0x0001
const STUN_BINDING_SUCCESS = 0x0101
const STUN_MAGIC_COOKIE = 0x2112a442
const STUN_XOR_MAPPED_ADDRESS = 0x0020

/** Build the minimal RFC 5389 IPv4 Binding Success response used by E2E. */
function stunBindingResponse(request: Buffer, remote: RemoteInfo): Buffer | null {
  if (request.length < 20) return null
  if (request.readUInt16BE(0) !== STUN_BINDING_REQUEST) return null
  if (request.readUInt32BE(4) !== STUN_MAGIC_COOKIE) return null
  const octets = remote.address.split('.').map(Number)
  if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return null

  // RFC 5389 Binding Success with one IPv4 XOR-MAPPED-ADDRESS attribute.
  const response = Buffer.alloc(32)
  response.writeUInt16BE(STUN_BINDING_SUCCESS, 0)
  response.writeUInt16BE(12, 2)
  request.copy(response, 4, 4, 20) // magic cookie + transaction id
  response.writeUInt16BE(STUN_XOR_MAPPED_ADDRESS, 20)
  response.writeUInt16BE(8, 22)
  response[24] = 0
  response[25] = 0x01
  response.writeUInt16BE(remote.port ^ (STUN_MAGIC_COOKIE >>> 16), 26)
  for (let index = 0; index < 4; index += 1) {
    response[28 + index] = octets[index]! ^ request[4 + index]!
  }
  return response
}

/**
 * Give every E2E browser a routable, non-mDNS candidate without public UDP.
 * Firefox can suppress host candidates on hosted runners, while WebKit isolates
 * mDNS names by browser context.
 */
function serveE2ELoopbackStun(): Plugin {
  return {
    name: 'oj-e2e-loopback-stun',
    configurePreviewServer(server) {
      const port = Number(process.env.OJ_E2E_STUN_PORT)
      if (!Number.isInteger(port) || port <= 0 || port > 65_535) return
      const socket = createSocket('udp4')
      socket.on('message', (request, remote) => {
        const response = stunBindingResponse(request, remote)
        if (response) socket.send(response, remote.port, remote.address)
      })
      socket.on('error', (error) => {
        server.config.logger.error(`E2E loopback STUN failed: ${error.message}`)
      })
      socket.bind(port, '127.0.0.1')
      server.httpServer?.once('close', () => socket.close())
    },
  }
}

/**
 * The engine for a page (`?core=web`) is pinned to the build: a production
 * build inlines the SHA-256 of the `public/core-web/index.json` it copies, and
 * the page refuses an index of another build (`src/core/web/webAssets.ts`). A
 * page is therefore never run with an engine from another deploy, whatever a
 * cache or an updated service worker holds. The dev server pins nothing, so
 * `bun run build:core-web` while it runs is picked up.
 */
const CORE_WEB_INDEX = fileURLToPath(new URL('./public/core-web/index.json', import.meta.url))
const CORE_WEB_STAGED = existsSync(CORE_WEB_INDEX)

function pinCoreWeb(): Plugin {
  return {
    name: 'openjammer-pin-core-web',
    config(_config, { command }) {
      const pin = command === 'build' && CORE_WEB_STAGED ? createHash('sha256').update(readFileSync(CORE_WEB_INDEX)).digest('hex') : null
      // Whether the engine for a page is in this build: then it is what a browser opens by default (`src/core/coreSwitch.ts`).
      return { define: { __OJ_CORE_WEB_PIN__: JSON.stringify(pin), __OJ_CORE_WEB_STAGED__: JSON.stringify(CORE_WEB_STAGED) } }
    },
  }
}

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkgVersion),
    __APP_BUILD__: JSON.stringify(buildCommit()),
  },
  plugins: [
    pinCoreWeb(),
    serveE2ELoopbackStun(),
    simulateE2EOriginOutage(),
    serveDownloadPage(),
    wasm(),
    topLevelAwait(),
    react(),
    VitePWA({
      // PROMPT, not autoUpdate: a new service worker must NEVER silently reload
      // the page (and yank the AudioContext) mid-performance. The app surfaces a
      // non-blocking prompt and applies the update on idle (see PwaUpdatePrompt).
      registerType: 'prompt',
      // Keep the fetch handler self-contained. A split Workbox runtime can leave
      // a cold, fully-offline browser unable to start the worker that owns the
      // precache, stranding even assets that are present in CacheStorage.
      includeAssets: ['favicon.ico', 'robots.txt', 'apple-touch-icon.png'],
      manifest: {
        name: 'OpenJammer',
        short_name: 'OpenJammer',
        description: 'Node-based music generation tool for live performances',
        theme_color: '#0a0a0f',
        background_color: '#0a0a0f',
        display: 'standalone',
        orientation: 'landscape',
        icons: [
          {
            src: 'pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png'
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png'
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable'
          }
        ]
      },
      workbox: {
        inlineWorkboxRuntime: true,
        // The application entry imports the CRDT and audio-engine wasm modules.
        // Caching only JS/CSS leaves the offline shell stranded before React can
        // mount, even though the navigation itself is served successfully.
        // `core-web/` is the engine for a page with its kinds, examples and
        // their bytes: precached with the page that was built with it, so the
        // page runs offline and an installed worker serves one build's page
        // and engine together (the page also checks the index's hash).
        // Only when it is staged: a pattern that matches nothing is a build warning.
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2,wasm}', ...(CORE_WEB_STAGED ? ['core-web/index.json', 'core-web/**/*.oj', 'core-web/examples/*.blobs/*'] : [])],
        // Allow larger files (audio samples can be big)
        maximumFileSizeToCacheInBytes: 50 * 1024 * 1024, // 50MB
        // The static /download page is NOT the SPA. Without this, the SW's
        // NavigationRoute serves the cached app shell (index.html) for the
        // /download navigation — so the welcome screen re-renders instead of the
        // download page ("looks like a refresh"). Excluding it lets the request
        // hit the network/host, which serves public/download/index.html.
        // Nor are the downloads for outside agents (`scripts/build-door.ts`).
        navigateFallbackDenylist: [/^\/download/, /^\/agent\//],
        runtimeCaching: [
          // Audio files - CacheFirst with long expiration
          {
            urlPattern: /\.(?:mp3|wav|ogg|m4a|flac|webm)$/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'audio-samples-cache',
              expiration: {
                maxEntries: 200,
                maxAgeSeconds: 60 * 60 * 24 * 30 // 30 days
              },
              cacheableResponse: {
                statuses: [0, 200]
              }
            }
          },
          // Instrument samples from CDN
          {
            urlPattern: /^https:\/\/.*\.(?:githubusercontent|unpkg|jsdelivr|cloudfront)\..*\.(?:mp3|wav|ogg)$/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'instrument-samples-cache',
              expiration: {
                maxEntries: 500,
                maxAgeSeconds: 60 * 60 * 24 * 30 // 30 days
              },
              cacheableResponse: {
                statuses: [0, 200]
              }
            }
          }
        ]
      }
    })
  ],
  resolve: {
    alias: {
      // Use Loro's bundler entry so its 3 MB WASM is emitted as a real asset
      // instead of a 4.3 MB minified base64 JavaScript module. Collaboration is
      // imported on first host/join (see collabStore), and the PWA glob below
      // precaches `.wasm`, so that first use still works when fully offline.
      'loro-crdt': fileURLToPath(new URL('./node_modules/loro-crdt/bundler/index.js', import.meta.url)),
      '@': '/src',
      // The shared TS protocol package (the wire/event SSOT). Aliased so both the
      // bare workspace specifier and app code resolve to the single source file
      // without a build step. Mirrors the tsconfig `paths` + vitest alias.
      '@openjammer/oj-protocol': '/packages/oj-protocol-ts/src/index.ts',
      // The design-token SSOT (themes + engine). Same alias-only pattern as the
      // protocol package — generated CSS is imported by relative path in main.tsx.
      '@openjammer/oj-tokens': '/packages/oj-tokens/src/index.ts',
      // The presentational component library (theme-agnostic primitives).
      '@openjammer/oj-ui': '/packages/oj-ui/src/index.ts',
      events: 'rollup-plugin-node-polyfills/polyfills/events'
    }
  },
  build: {
    // Default 500 kB is too tight for an app that bundles a CRDT + markdown +
    // tree-view stack; 900 kB is the honest ceiling AFTER the split below. We do
    // NOT raise it to paper over a fat entry — the manualChunks split keeps the
    // entry under it (see below).
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        // HARD-WON LESSON: hand-splitting React/scheduler/the app's own modules
        // into vendor chunks caused production-only circular ESM init crashes
        // (white screen before React mounted). So this split is deliberately
        // NARROW: it only peels off a few LEAF third-party libraries that have
        // no import edge back into app code or React internals — the CRDT
        // (loro-crdt, ~MB of wasm-bindgen glue), the markdown renderer stack
        // (react-markdown/remark/micromark/unified — large but isolated, only
        // pulled in by the command bar), and the tree-view + beat-detector
        // leaves. React, react-dom, zustand, cmdk and ALL src/ stay in the
        // entry chunk untouched, so the load-order that React's mount depends on
        // is byte-for-byte what Rollup already proved safe. Anything that is not
        // one of these explicit leaves falls through to Rollup's default
        // chunking — no broad `node_modules` catch-all that could re-trip the
        // circular-init crash.
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined
          // Normalize Windows + pnpm-style paths to a forward-slash form so the
          // package-name match below is platform-independent.
          const path = id.replace(/\\/g, '/')
          // react-dom is the single largest dependency (~520 kB of source). It
          // and its runtime peers (react, scheduler, the react-reconciler) form
          // a self-contained vendor island with NO import edge back into app
          // code, so peeling them into one `react-vendor` chunk is safe — unlike
          // the earlier broken attempt that grouped app modules WITH React and
          // tripped a circular-init order bug. The e2e smoke (clicks "Play here",
          // asserts the worklet posts `ready` and React actually mounted) is the
          // guard that this load order stays correct.
          if (
            /\/node_modules\/(react|react-dom|scheduler|react-reconciler|use-sync-external-store)\//.test(
              path,
            )
          )
            return 'react-vendor'
          if (path.includes('/node_modules/loro-crdt/')) return 'loro-crdt'
          if (
            /\/node_modules\/(react-markdown|remark-[^/]+|remark|rehype-[^/]+|micromark[^/]*|mdast-[^/]+|hast-[^/]+|unist-[^/]+|unified|vfile[^/]*|property-information|space-separated-tokens|comma-separated-tokens|decode-named-character-reference|character-entities[^/]*|trim-lines|trough|bail|is-plain-obj|ccount|markdown-table|zwitch|longest-streak|html-url-attributes|estree-util-[^/]+|devlop|html-void-elements|web-namespaces)\//.test(
              path,
            )
          )
            return 'markdown'
          // The file-tree view (react-arborist + its react-dnd/redux runtime)
          // and the toast layer (sonner) are large, self-contained leaves used
          // only by a few panels — split so they don't weigh the entry.
          if (
            /\/node_modules\/(react-arborist|react-dnd|react-dnd-html5-backend|dnd-core|@react-dnd\/[^/]+|redux|@redux\/[^/]+)\//.test(
              path,
            )
          )
            return 'tree-view'
          if (path.includes('/node_modules/sonner/')) return 'sonner'
          // idb-keyval is a tiny, dependency-free persistence leaf. Keeping it
          // separate prevents the project store's IndexedDB adapter from tipping
          // the initial app chunk over the enforced budget.
          if (path.includes('/node_modules/idb-keyval/')) return 'idb-keyval'
          return undefined
        },
      },
    },
  },
  // Worker configuration for AudioWorklet modules
  worker: {
    format: 'es'
  },
  // Cross-Origin Isolation (U17) — required for SharedArrayBuffer, which the
  // ojcore-wasm AudioWorklet uses for the zero-latency UI<->engine command ring.
  // These headers make `crossOriginIsolated === true` so SAB is available.
  //
  // PRODUCTION HOSTING MUST SERVE THESE TOO. Any host serving the built `dist/`
  // (Vercel/Netlify/nginx/etc.) has to emit the same two response headers on the
  // app's HTML/JS, or the wasm executor silently falls back to the (functional,
  // higher-latency) postMessage control path and SharedArrayBuffer is undefined:
  //     Cross-Origin-Opener-Policy: same-origin
  //     Cross-Origin-Embedder-Policy: require-corp
  // (e.g. Vercel: vercel.json `headers`; nginx: `add_header`; Netlify: _headers.)
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp'
    },
    // Tauri dev: keep Vite's file watcher OUT of the Rust build output. During
    // `tauri dev`, cargo locks `target/**/*.dll` while linking, and chokidar
    // throws `EBUSY: resource busy or locked` watching it — which crashes the
    // dev server and aborts the whole `beforeDevCommand`. Ignoring the Rust dirs
    // (and the worktree's `.claude/`) makes `tauri dev` reliable on this layout.
    // NOTE: do NOT ignore '.claude' here — this worktree itself lives under a
    // '.claude/worktrees/…' path, so that glob would match the WHOLE project and
    // silently disable HMR for all of src/. Only the Rust build output needs
    // ignoring (the EBUSY culprit is target/**/*.dll while cargo links).
    watch: {
      ignored: ['**/target/**', '**/src-tauri/target/**']
    }
  },
  preview: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp'
    }
  }
})
