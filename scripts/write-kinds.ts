/**
 * Writes what the engine says of every kind that ships, a file each, for the
 * interface's tests: `src/core/__tests__/fixtures/kinds/<kind>.json`. Run it
 * after a kind is added, or its ports or its add-on change:
 *
 *   bun run kinds
 *
 * It builds the engine first. `OJ=<path>` asks one that is built already.
 */

import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = join(import.meta.dir, '..');
const folder = join(root, 'src/core/__tests__/fixtures/kinds');

const oj = process.env.OJ ? [process.env.OJ] : ['cargo', 'run', '-q', '-p', 'oj', '--'];
const engine = Bun.spawnSync([...oj, 'kinds', '--json'], { cwd: join(root, 'core'), env: { ...process.env, OJ_HOME: join(root, 'core') }, stderr: 'inherit' });
if (!engine.success) process.exit(engine.exitCode ?? 1);
const kinds = JSON.parse(engine.stdout.toString()) as { id: string; dir: string | null }[];

mkdirSync(folder, { recursive: true });
const files = new Set(kinds.map(({ id }) => `${id}.json`));
for (const file of readdirSync(folder)) if (!files.has(file)) rmSync(join(folder, file));
for (const kind of kinds) {
    const said = { ...kind, dir: kind.dir && relative(root, kind.dir).replaceAll('\\', '/') };
    await Bun.write(join(folder, `${kind.id}.json`), `${JSON.stringify(said, null, 2)}\n`);
}
console.log(`${kinds.length} kinds in ${relative(root, folder)}`);
