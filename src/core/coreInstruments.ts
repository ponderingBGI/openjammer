/**
 * The Instrument card's picker on the core: what it lists, and what a row
 * makes of the node.
 *
 * - An instrument, and a card of an older song that plays a drawn one
 *   (`audio.voice`, `audio.drums`), choose among the instruments that ship
 *   (`recorded.ts`): a row is a kind and what is set on it.
 * - `audio.soundfont` plays a preset of a SoundFont. The catalogue's General
 *   MIDI instruments are the 128 programs of bank 0 in order, so an
 *   instrument is `bank=0 preset=<program>`, and the drum kits are bank 128.
 *
 * Pure data and functions; the face is `CoreVoicePicker.tsx`.
 */

import type { InstrumentCategory } from '../audio/instrumentCatalog';
import { VOICE_FAMILIES, voiceFamilyOf } from './liveFaces';
import { DRUM_KIT, DRUM_KITS, GM_PROGRAMS, playsProgram, RECORDED, recordedOf, VOICE, wordsOf, type Choice } from './recorded';

/** One of what a card can play. */
export interface PickerRow {
    key: string;
    label: string;
    /** The kind whose picture it wears. */
    kind: string;
    /** The constants choosing it sets. */
    sets: Readonly<Record<string, number>>;
    /** What it makes the node, for one that is another kind. */
    choice?: Choice;
}

const matches = (query: string, ...texts: string[]) => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const hay = texts.join(' ').toLowerCase();
    return words.every((word) => hay.includes(word));
};

/** What an instrument can play instead, family by family, found by any name people have for it. */
export const instrumentRows = (query: string): PickerRow[] => RECORDED
    .filter((choice) => !query.trim() || matches(query, ...wordsOf(choice)))
    .map((choice) => ({ key: choice.name, label: choice.name, kind: choice.kind, sets: choice.sets, choice }));

/** What an instrument is called by what it plays. */
export const instrumentName = (kind: string, family = 0): string => recordedOf(kind)?.name ?? (kind === VOICE ? VOICE_FAMILIES[voiceFamilyOf(family)]! : 'Drums');

/** What is turned through on a card's picture: all but the kits, whose cards have none. */
const ROUND: readonly Choice[] = RECORDED.filter(({ kind }) => !DRUM_KITS.has(kind));
const KITS: readonly Choice[] = RECORDED.filter(({ kind }) => DRUM_KITS.has(kind));

/** The instrument nearest to each family of `audio.voice`. */
const NEAREST: readonly string[] = [
    'Synth', 'Piano', 'Electric piano', 'Organ', 'Marimba', 'Tubular bells', 'Acoustic guitar', 'Bass',
    'Strings', 'Brass', 'Saxophone', 'Flute', 'Lead', 'Pad', 'Marimba', 'Kalimba',
];

/** The instrument after this one, or before it. A drawn voice goes on to the one nearest to it. */
export function turned(kind: string, family: number, by: 1 | -1): Choice {
    const now = recordedOf(kind);
    const at = ROUND.findIndex(({ name }) => name === (now?.name ?? NEAREST[voiceFamilyOf(family)]));
    // One that is drawn stands just before what is nearest to it.
    return ROUND[(at + (now || by < 0 ? by : 0) + ROUND.length) % ROUND.length]!;
}

/** A sound to play instead: the next kit for a kit. `alike` stays with the basses for a bass, the guitars for a guitar, as long as there are two. */
export function otherSound(kind: string, family: number, by: 1 | -1, alike = false): Choice {
    const kit = DRUM_KITS.has(kind) || kind === 'audio.drums';
    const now = recordedOf(kind);
    const sort = alike && now?.name.toLowerCase().split(' ').at(-1);
    const same = kit ? KITS : sort ? ROUND.filter(({ name }) => name.toLowerCase().split(' ').includes(sort)) : [];
    if (same.length < 2) return turned(kind, family, by);
    return same[(same.findIndex((one) => one.kind === kind) + by + same.length) % same.length]!;
}

/** The bank General MIDI fonts keep their drum kits in. */
export const DRUM_BANK = 128;

const CATEGORY_ORDER: readonly InstrumentCategory[] = ['piano', 'strings', 'guitar', 'bass', 'woodwinds', 'brass', 'synth', 'percussion', 'world'];

/** What an `audio.soundfont` can play: the programs of General MIDI, family by family, and the drum kit. */
export function soundfontRows(query: string): PickerRow[] {
    const programs = GM_PROGRAMS.map((definition, program) => ({ ...definition, program }));
    const rows = CATEGORY_ORDER.flatMap((category) => programs
        .filter((one) => one.category === category && matches(query, one.name, category))
        .map(({ id, name, program }): PickerRow => ({ key: id, label: name, kind: playsProgram(program).kind, sets: { bank: 0, preset: program } })));
    if (matches(query, 'drum kit drums percussion standard')) rows.push({ key: 'drums', label: 'Drum kit', kind: DRUM_KIT.kind, sets: { bank: DRUM_BANK, preset: 0 } });
    return rows;
}

/**
 * What a SoundFont node plays, as its picker says it: the name of the row it
 * is (a General MIDI program, the drum kit), else its bank and preset, which a
 * font of its own may keep anywhere.
 */
export function soundfontName(bank: number, preset: number): string {
    if (bank === 0 && GM_PROGRAMS[preset]) return GM_PROGRAMS[preset]!.name;
    if (bank === DRUM_BANK && preset === 0) return 'Drum kit';
    return `Bank ${bank}, preset ${preset}`;
}

/** The bank or preset an `audio.soundfont` plays for a value, as the kind reads it: cut to a whole number, within its range. */
export function soundfontNumberOf(value: number, max: number): number {
    return Number.isFinite(value) ? Math.min(max, Math.max(0, Math.trunc(value))) : 0;
}

/** Whether a row is what a node plays now. */
export function isCurrent(row: PickerRow, values: Readonly<Record<string, number>>): boolean {
    return Object.entries(row.sets).every(([port, value]) => values[port] === value);
}
