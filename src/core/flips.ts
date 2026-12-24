import type { KindPort } from './protocol';

/** What a hand holds down for as long as it lasts, though it is on or off: a pedal, and what a key does. */
const HELD: ReadonlySet<string> = new Set(['pedal', 'sustain', 'held']);

/** Whether an input is on or off and stays so, as a mute does: then a pad changes it with each press. */
export const flips = ({ name, choices }: Pick<KindPort, 'name' | 'choices'>): boolean => choices?.join() === 'off,on' && !HELD.has(name);
