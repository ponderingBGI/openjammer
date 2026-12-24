/**
 * The sounds that ship with Openjammer: `core/sounds/<hash>`, the bytes the
 * shipped instruments name in their `patch.oj` (`core/sounds/README.md`).
 * The builds that carry them (`build-core-bundle.ts`, `build-core-web.ts`)
 * ask here which there are, so both hold them to the same rule: each file is
 * the bytes its name says, some shipped kind names it, and each one a kind
 * names is there.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { namedBlobs } from '../src/core/web/webBlobs';

/** The hashes of the sounds the shipped kinds of `home` (`core/`, or an `OJ_HOME`) play, sorted. Throws with every problem. */
export function shippedSounds(home: string): string[] {
  const readers = new Map<string, string>();
  const kinds = join(home, 'kinds');
  for (const kind of readdirSync(kinds).sort()) {
    const patch = join(kinds, kind, 'patch.oj');
    if (!existsSync(patch)) continue;
    for (const hash of namedBlobs(readFileSync(patch, 'utf8')).keys()) if (!readers.has(hash)) readers.set(hash, kind);
  }
  const folder = join(home, 'sounds');
  // Beside the sounds, folders: what they were made with.
  const there = existsSync(folder) ? readdirSync(folder, { withFileTypes: true }).filter((one) => one.isFile() && !one.name.startsWith('.') && !one.name.endsWith('.md')).map(({ name }) => name) : [];
  const problems = [...readers].filter(([hash]) => !there.includes(hash)).map(([hash, kind]) => `${kind} names ${hash}, which is not in ${folder}`);
  for (const name of there) {
    if (!readers.has(name)) problems.push(`${join(folder, name)}: no shipped kind names it`);
    else if (createHash('sha256').update(readFileSync(join(folder, name))).digest('hex') !== name) problems.push(`${join(folder, name)}: its bytes are not the ones its name says`);
  }
  if (problems.length) throw new Error(problems.join('\n  '));
  return there.sort();
}
