/**
 * Every kind that ships, as `oj kinds --json` says it, a file each:
 * `kinds/<kind>.json`. `bun run kinds` writes them anew from the engine.
 */

import type { Kind } from '../../protocol';

export default Object.values(import.meta.glob<Kind>('./kinds/*.json', { eager: true, import: 'default' })).sort((a, b) => (a.id < b.id ? -1 : 1));
