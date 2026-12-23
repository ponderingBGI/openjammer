import type { Drawing } from './drawing';
import { EFFECTS } from './effects';
import { INSTRUMENTS } from './note';

/** The kinds that have a picture. */
export const DRAWINGS: Readonly<Record<string, Drawing>> = { ...INSTRUMENTS, ...EFFECTS };
