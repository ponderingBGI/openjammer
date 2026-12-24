/** What is added to a song and has a key of its own begins in the song's. */

import { songKey } from '../components/PianoRoll/songKey';
import { readKey } from '../music/key';
import { INTERVALS } from '../music/scale';
import { useArrangementStore } from '../store/arrangementStore';
import type { Kind } from './protocol';

/** The scale that lets every note be: a kind that has it moves only what is wrong. */
const ANY = 'all_keys';

/** The inputs `key` and `scale` of a kind as the song has them, or nothing where it has neither. */
export function inSongKey(kind: Kind | undefined): Record<string, number> | undefined {
    const song = useArrangementStore.getState().arrangement;
    const choices = (name: string) => kind?.in.find((port) => port.name === name)?.choices;
    const [roots, scales] = [choices('key'), choices('scale')];
    if (!song || roots?.length !== 12 || !scales) return undefined;
    // A guess from the notes is good enough to play with, but not to move what somebody sings.
    const key = scales.includes(ANY) ? readKey(song.key) : songKey(song);
    if (!key) return undefined;
    const own = scales.indexOf(key.mode.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`));
    const scale = own >= 0 || scales.includes(ANY) ? own : scales.indexOf(INTERVALS[key.mode].includes(3) ? 'minor' : 'major');
    return scale < 0 ? undefined : { key: key.root, scale };
}
