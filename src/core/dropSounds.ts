/**
 * Sounds let go together, as what a person would make of them: samples of one
 * instrument, named by their notes, are that instrument over the keyboard; short
 * sounds are pads to hit, a kick first; long ones each stay a card of their own,
 * and a whole song or a long loop is played by an `audio.player`.
 */

import { freePad, PAD_ROOTS, padsOf, rootPort, zonePort, zonesOf } from './coreSampler';

/** A sound that is kept beside the patch. */
export interface KeptSound {
    /** The file's own name. */
    name: string;
    constant: string;
    seconds: number;
    /** The note the file itself says it is, if it does. */
    root: number | null;
    /** It is a song or a long loop ({@link isSong}): how a player plays it. */
    song?: { start: 'bar' | 'phrase'; repeat: boolean };
}

/** The longest a sound is that is a sample; what goes on for longer is played as a song. */
const SAMPLE_MOST = 10;
/** The longest a sound is that comes in on the next bar, as a loop does; a song comes in with a phrase. */
export const LOOP_MOST = 20;
export const isSong = (seconds: number) => seconds > SAMPLE_MOST;

/** Whether files let go together are samples of one instrument, by their names: each a note of its own. */
export const areNotes = (names: readonly string[]) => names.length > 1 && notesOf(names.map((name) => ({ name, root: null }))) !== null;

/** The inputs of a player for a song: its choices are the numbers of its manifest. */
const songSets = ({ constant, song }: KeptSound) => [`song=${constant}`, ...(song!.start === 'phrase' ? ['start=3'] : []), ...(song!.repeat ? ['repeat=1'] : [])].join(' ');

/** A node to make of sounds. */
export interface SoundNode {
    kind: 'audio.sample' | 'audio.sampler' | 'audio.player';
    set: string;
    /** It is hit on its card, and leaves the keyboard to what that plays. */
    byHand?: boolean;
}

/** The longest a sound for a pad is: four bars at a slow beat would be a loop, which is no hit. */
const SHORT = 6;
/** How many sounds one sampler holds. */
const MOST = PAD_ROOTS.length;

/** The drums a file's name may say, in the order they are laid out. */
const DRUMS = [/kick|\bbd\b|bass ?drum/, /snare|\bsd\b/, /rim|stick/, /clap|snap/, /closed|\bch\b|\bchh\b/, /hat|\bhh\b|\boh\b|\bohh\b/, /tom/, /ride|crash|cymbal/];
const words = (name: string) => name.replace(/\.[^.]*$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^a-z0-9#]+/g, ' ');
const drumOf = (name: string) => {
    const at = DRUMS.findIndex((drum) => drum.test(words(name)));
    return at < 0 ? DRUMS.length : at;
};
/** A kick first, and sounds of one kind by their names. */
const byDrum = (a: KeptSound, b: KeptSound) => drumOf(a.name) - drumOf(b.name) || a.name.localeCompare(b.name, undefined, { numeric: true });

const SEMITONES: Readonly<Record<string, number>> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };

/** The note a name ends in or has in it, `Piano C#4` or `vln_Bb3_soft`, and the name without it. Middle C is C4. */
export function noteIn(name: string): { note: number; rest: string } | null {
    const bare = name.replace(/\.[^.]*$/, '');
    const found = [...bare.matchAll(/(?<![A-Za-z])([A-Ga-g])([#b♯♭]?)(-?\d)(?![0-9A-Za-z#])/g)].at(-1);
    if (!found) return null;
    const [text, letter, sign, octave] = found;
    const note = 12 * (Number(octave) + 1) + SEMITONES[letter!.toLowerCase()]! + (sign === '' ? 0 : sign === '#' || sign === '♯' ? 1 : -1);
    return note >= 0 && note <= 127 ? { note, rest: bare.slice(0, found.index) + bare.slice(found.index + text.length) } : null;
}

/** The note of each sound when they are samples of one instrument: each a note of its own, said by its name or else by its file. */
function notesOf(sounds: ReadonlyArray<Pick<KeptSound, 'name' | 'root'>>): number[] | null {
    const named = sounds.map(({ name }) => noteIn(name));
    // `kick_a1` and `kick_a2` are two takes of a kick, and no A.
    const same = named.every((one) => one && one.rest === named[0]!.rest) && drumOf(sounds[0]!.name) === DRUMS.length;
    const notes = same ? named.map((one) => one!.note) : sounds.map(({ root }) => root);
    return notes.every((note): note is number => note !== null) && new Set(notes).size === notes.length ? notes : null;
}

/** As many as a sampler holds, spread evenly from the lowest to the highest. */
const spread = <T>(items: readonly T[]): T[] =>
    items.length <= MOST ? [...items] : Array.from({ length: MOST }, (_, i) => items[Math.round((i * (items.length - 1)) / (MOST - 1))]!);

const sampler = (zones: ReadonlyArray<readonly [constant: string, root: number]>, more: string) =>
    [...zones.flatMap(([constant, root], i) => [`${zonePort(i + 1)}=${constant}`, `${rootPort(i + 1)}=${root}`]), ...(more ? [more] : [])].join(' ');

export function nodesOfSounds(all: readonly KeptSound[]): SoundNode[] {
    const songs = all.filter(({ song }) => song).map((sound): SoundNode => ({ kind: 'audio.player', set: songSets(sound) }));
    return [...nodesOfSamples(all.filter(({ song }) => !song)), ...songs];
}

function nodesOfSamples(sounds: readonly KeptSound[]): SoundNode[] {
    const alone = ({ constant }: KeptSound): SoundNode => ({ kind: 'audio.sample', set: `sample=${constant}` });
    if (sounds.length < 2) return sounds.map(alone);
    const notes = notesOf(sounds);
    if (notes) {
        const zones = sounds.map(({ constant }, i) => [constant, notes[i]!] as const).sort(([, a], [, b]) => a - b);
        return [{ kind: 'audio.sampler', set: sampler(spread(zones), '') }];
    }
    const hits = sounds.filter(({ seconds }) => seconds <= SHORT)
        .sort(byDrum);
    const rest = sounds.filter(({ seconds }) => seconds > SHORT);
    const pads: SoundNode[] = [];
    for (let i = 0; i < hits.length; i += MOST) {
        const some = hits.slice(i, i + MOST);
        // The pedal is down, so a hit is heard to its end however short the press, and it begins as sharp as it was recorded.
        pads.push(some.length === 1 ? alone(some[0]!) : { kind: 'audio.sampler', set: sampler(some.map(({ constant }, n) => [constant, PAD_ROOTS[n]!]), 'attack=0 sustain=1 pedal=1'), byHand: true });
    }
    return [...pads, ...rest.map(alone)];
}

/** What is written on a sampler's card, as its zones and the pads among them. */
function padsIn(sets: ReadonlyMap<string, string>) {
    const zones = zonesOf(Object.fromEntries([...sets].map(([port, value]) => [port, value.startsWith('blob:') ? value : Number(value)])));
    return { zones, pads: padsOf(zones, Number(sets.get('pedal'))) };
}

/** The input a sound let go anywhere on a card goes into: the one of a sample or a player, the first of a sampler that is no card of pads. */
export function soundInput(kind: string, sets: ReadonlyMap<string, string>): string | undefined {
    if (kind === 'audio.sample') return 'sample';
    if (kind === 'audio.player') return 'song';
    return kind === 'audio.sampler' && !padsIn(sets).pads.length ? zonePort(1) : undefined;
}

/**
 * What short sounds let go on a card of pads set there: each is one more pad,
 * as long as there is room. `sets` is what is written on the card. The sounds
 * that found no room, or are no hits, are the `rest`; all are when it has no pads.
 */
export function intoPads(sets: ReadonlyMap<string, string>, wired: (port: string) => boolean, sounds: readonly KeptSound[]): { set: Array<readonly [port: string, value: string]>; rest: KeptSound[] } {
    const { zones, pads } = padsIn(sets);
    if (!pads.length) return { set: [], rest: [...sounds] };
    const free = zones.filter(({ n, constant }) => !constant && !wired(zonePort(n)) && !wired(rootPort(n)));
    const set: Array<readonly [string, string]> = [];
    const rest = sounds.filter(({ seconds }) => seconds > SHORT);
    for (const sound of sounds.filter(({ seconds }) => seconds <= SHORT).sort(byDrum)) {
        const root = freePad(pads);
        const zone = root === undefined ? undefined : free.shift();
        if (root === undefined || !zone) {
            rest.push(sound);
            continue;
        }
        pads.push({ ...zone, root });
        set.push([zonePort(zone.n), sound.constant], [rootPort(zone.n), String(root)]);
    }
    return { set, rest };
}
