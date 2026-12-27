import { DRUM_KITS, recordedOf, type Choice } from './recorded';

const KICK = 36;

/** The C in the middle of what an instrument plays; of a kit, the kick. */
export function triedKey({ kind, sets }: Choice): number {
    if (DRUM_KITS.has(kind)) return KICK;
    const [low, high] = recordedOf(kind)?.keys ?? [0, 127];
    return 12 * Math.round(((low + high) / 2 - (sets.transpose ?? 0)) / 12);
}
