#!/usr/bin/env bun
/**
 * Build the program that lets an outside agent into Openjammer
 * (`packages/oj-door`) and put it where the site serves it:
 *
 *   bun run build:door
 *
 *   public/agent/openjammer.mcpb        for Claude Desktop: a zip with a manifest
 *   public/agent/openjammer-agent.tgz   for everything that starts a command: `npx -y <its address>`
 *   public/agent/openjammer-agent.mjs   the program itself, which the desktop app hands over (`agent_program.rs`)
 *
 * All hold the same single file, which needs nothing but Node.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { zipSync } from 'fflate';

const root = resolve(import.meta.dir, '..');
const from = join(root, 'packages', 'oj-door');
const out = join(root, 'public', 'agent');
const PROGRAM = 'openjammer-agent.mjs';
const NOTICES = 'THIRD-PARTY-LICENSES.txt';

function fail(message: string): never {
  console.error(`[door] ${message}`);
  process.exit(1);
}

const { version } = JSON.parse(readFileSync(join(from, 'package.json'), 'utf8')) as { version: string };
const manifest = JSON.parse(readFileSync(join(from, 'manifest.json'), 'utf8')) as { version: string };
if (manifest.version !== version) fail(`manifest.json says ${manifest.version} and package.json ${version}: they are one program`);

const stage = mkdtempSync(join(tmpdir(), 'oj-door-'));
const built = await Bun.build({
  entrypoints: [join(from, 'src', 'main.ts')],
  outdir: stage,
  naming: PROGRAM,
  target: 'node',
  format: 'esm',
  minify: { whitespace: true, syntax: true },
  sourcemap: 'external',
  // Two optional speed-ups of `ws`, which does without them.
  external: ['bufferutil', 'utf-8-validate'],
});
if (!built.success) fail(built.logs.join('\n'));

for (const file of ['package.json', 'README.md']) copyFileSync(join(from, file), join(stage, file));
copyFileSync(join(root, 'LICENSE'), join(stage, 'LICENSE'));

// The licences of what is inside the one file, which each ask to be kept with it.
const { sources } = JSON.parse(readFileSync(join(stage, `${PROGRAM}.map`), 'utf8')) as { sources: string[] };
const inside = [...new Set(sources.flatMap((source) => /.*node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(source)?.[1] ?? []))].sort();
const licences = inside.map((name) => {
  const folder = join(root, 'node_modules', name);
  const file = readdirSync(folder).find((entry) => /^licen[sc]e/i.test(entry));
  return file ? `${name}\n\n${readFileSync(join(folder, file), 'utf8').trim()}\n` : fail(`${name} is inside the program and has no licence file`);
});
writeFileSync(join(stage, NOTICES), licences.join(`\n${'-'.repeat(72)}\n\n`));

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const packed = spawnSync(process.execPath, ['pm', 'pack', '--ignore-scripts', '--filename', join(out, 'openjammer-agent.tgz')], { cwd: stage, encoding: 'utf8' });
if (packed.status !== 0) fail(`bun pm pack: ${packed.stderr || packed.stdout}`);

const bundle = zipSync({
  'manifest.json': readFileSync(join(from, 'manifest.json')),
  [PROGRAM]: readFileSync(join(stage, PROGRAM)),
  'icon.png': readFileSync(join(root, 'public', 'pwa-512x512.png')),
  'README.md': readFileSync(join(from, 'README.md')),
  LICENSE: readFileSync(join(root, 'LICENSE')),
  [NOTICES]: readFileSync(join(stage, NOTICES)),
});
writeFileSync(join(out, 'openjammer.mcpb'), bundle);
copyFileSync(join(stage, PROGRAM), join(out, PROGRAM));
rmSync(stage, { recursive: true, force: true });
console.log(`[door] openjammer.mcpb ${Math.round(bundle.length / 1024)} KiB and openjammer-agent.tgz in ${out}`);
