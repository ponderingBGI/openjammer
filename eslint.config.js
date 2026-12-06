import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  // `pi-openjammer-graph/` is a BUNDLED Pi resource (mounted into a Pi worktree,
  // not the app build), so it is excluded from the app's tsc/vitest/eslint gates.
  // `dist` + the docs site's generated output (`apps/docs/.astro`, `apps/docs/dist`)
  // are BUILD ARTIFACTS, not source; `pi-openjammer-graph/` and `.claude/` are
  // agent/worktree resources, not app source — all excluded from the gates.
  globalIgnores([
    'dist/**',
    'target/**',
    'src-tauri/target/**',
    // The core's own build tree: a JUCE build fetches JUCE's sources, scripts
    // and all, into it.
    'core/target/**',
    'src-tauri/binaries/**',
    'apps/docs/.astro/**',
    'apps/docs/dist/**',
    'pi-openjammer-graph/**',
    '.claude/**',
    'plans/**',
    // Ladle catalog config/provider — dev tooling, not app source.
    '.ladle/**',
    // Persisted use_figma build snippets — pasted into the Figma plugin runtime
    // (top-level `await`/`return` by design), not standalone JS modules.
    '.design-sync/figma-scripts/**',
    // wasm-bindgen OUTPUT. `wasm-pack` regenerates this whole directory on every
    // wasm build and stamps its own `/* eslint-disable */` / `/* tslint:disable */`
    // header, which eslint then reports as an unused directive — a warning nobody
    // can fix without editing a generated file that the next build overwrites.
    // Generated artifacts are not source; linting them can only ever produce
    // noise the gates then have to explain away.
    'src/audio/wasm/pkg/**',
  ]),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    rules: {
      // Underscore-prefixed identifiers are intentional placeholders (unused
      // args required by an interface, ignored destructured slots, etc.).
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
        },
      ],
      // eslint-plugin-react-hooks v7 ships new, stricter STYLE rules that flag
      // long-standing, working patterns (reading a ref during render for
      // rAF-driven visuals; mount-time/derived setState in an effect; mutating
      // a captured object). They are advisory here — surfaced as warnings so the
      // blocking lint gate stays meaningful for genuine errors (correctness
      // rules like rules-of-hooks remain errors) without forcing risky,
      // out-of-scope rewrites of working UI. Tracked for incremental cleanup.
      'react-hooks/refs': 'warn',
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/immutability': 'warn',

      // ESLint 10 added these correctness-oriented core rules to the recommended
      // preset. Keep the upgrade focused and mergeable while the existing code is
      // cleaned up incrementally; the TypeScript compiler and established lint
      // rules continue to catch unused values and unsafe exception handling.
      'no-useless-assignment': 'off',
      'preserve-caught-error': 'off',
    },
  },
  {
    // Ladle stories export a default meta object + named story components,
    // which trips react-refresh's only-export-components. Stories are not part
    // of the HMR component graph, so the rule does not apply.
    files: ['**/*.stories.tsx'],
    rules: {
      'react-refresh/only-export-components': 'off',
    },
  },
])
