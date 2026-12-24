/**
 * What reads sound files in the page (`core/oj-web-files`, a WebAssembly
 * module), for the desktop app: the page of a browser gets it with the engine
 * (`build-core-web.ts`), and the app, whose engine is a program beside it,
 * gets it alone, where the page looks for it (`src/core/readSound.ts`).
 */
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '..');
const TARGET = join(ROOT, 'core', 'target');

/** Its build. */
export const soundReaderBuildCommand = (): string[] => [
  'cargo', 'build', '--release',
  '--manifest-path', join(ROOT, 'core', 'Cargo.toml'),
  '--target-dir', TARGET,
  '-p', 'oj-web-files', '--target', 'wasm32-unknown-unknown',
];

/** Put it where the page looks for it. An engine for a browser that lies there has its own, which its index names by its hash. */
export function stageSoundReader(): void {
  const folder = join(ROOT, 'public', 'core-web');
  if (existsSync(join(folder, 'index.json'))) return;
  mkdirSync(folder, { recursive: true });
  copyFileSync(join(TARGET, 'wasm32-unknown-unknown', 'release', 'oj_web_files.wasm'), join(folder, 'oj_web_files.wasm'));
}
