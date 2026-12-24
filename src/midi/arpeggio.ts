/**
 * Whether a device's own arpeggiator plays, read off its notes: a device does
 * not say so. It repeats the keys that are held, each time at exactly the
 * strength they were pressed with, which no hand does for long.
 */

/** How many notes in a row must repeat one before them. */
const REPEATS = 4;
/** With no note for this long, it has stopped. */
export const ARPEGGIO_RESTS_MS = 1500;
/** What a device set to one fixed strength sends: there a hand repeats exactly too. */
const FULL = 127;

/** Follow the keys of one device. The function takes each key pressed, and says whether an arpeggiator pressed it. */
export function followArpeggio(): (key: number, strength: number, at: number) => boolean {
    const pressed = new Map<number, number>();
    let repeats = 0;
    let last = -Infinity;
    return (key, strength, at) => {
        if (at - last > ARPEGGIO_RESTS_MS) {
            pressed.clear();
            repeats = 0;
        }
        last = at;
        const before = pressed.get(key);
        pressed.set(key, strength);
        if (strength === FULL || (before !== undefined && before !== strength)) repeats = 0;
        else if (before !== undefined) repeats++;
        // A new key joins an arpeggio that plays; before that, the repeats must follow one another.
        else if (repeats < REPEATS) repeats = 0;
        return repeats >= REPEATS;
    };
}
