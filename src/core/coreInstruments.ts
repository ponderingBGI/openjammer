/**
 * The Instrument card's picker on the core: what it lists, and what a row
 * makes of the node.
 *
 * - A recorded instrument, and a card that plays a drawn one (`audio.voice`,
 *   `audio.drums`), choose among the recorded instruments and the synths
 *   (`recorded.ts`): a row is a kind and what is set on it.
 * - `audio.soundfont` plays a preset of a SoundFont. The catalogue's General
 *   MIDI instruments are the 128 programs of bank 0 in order, so an
 *   instrument is `bank=0 preset=<program>`, and the drum kits are bank 128.
 *
 * Pure data and functions; the face is `CoreVoicePicker.tsx`.
 */

import type { InstrumentCategory } from '../audio/instrumentCatalog';
import { VOICE_FAMILIES, voiceFamilyOf } from './liveFaces';
import { GM_PROGRAMS, RECORDED, RECORDED_FAMILIES, recordedOf, SYNTHS, VOICE, wordsOf, type Choice } from './recorded';

/** One row of the picker: what it says and what choosing it sets. */
export interface PickerRow {
    key: string;
    label: string;
    /** Said beside it. */
    hint?: string;
    /** The constants choosing it sets. */
    sets: Readonly<Record<string, number>>;
    /** What it makes the node, for a row that is another kind. */
    choice?: Choice;
}

/** A group of rows under a heading. */
export interface PickerGroup {
    label: string;
    rows: PickerRow[];
}

const matches = (query: string, ...texts: string[]) => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const hay = texts.join(' ').toLowerCase();
    return words.every((word) => hay.includes(word));
};

/** The picker of an instrument: the recorded ones by family, then the synths, found by any name people have for them. */
export function instrumentRows(query: string): PickerGroup[] {
    return [...RECORDED_FAMILIES, { label: 'Synths', choices: SYNTHS }].flatMap(({ label, choices }) => {
        const rows = choices
            .filter((choice) => !query.trim() || matches(query, ...wordsOf(choice)))
            .map((choice): PickerRow => ({ key: choice.name, label: choice.name, sets: choice.sets, choice }));
        return rows.length ? [{ label, rows }] : [];
    });
}

/** Which row of the picker a node is, by its kind and its `family`; a drawn voice that is recorded now is none. */
export function choiceOf(kind: string, family = 0): Choice | undefined {
    return recordedOf(kind) ?? (kind === VOICE ? SYNTHS.find(({ sets }) => sets.family === voiceFamilyOf(family)) : undefined);
}

/** What an instrument is called by what it plays. */
export const instrumentName = (kind: string, family = 0): string => recordedOf(kind)?.name ?? (kind === VOICE ? VOICE_FAMILIES[voiceFamilyOf(family)]! : 'Drums');

/** What is turned through on a card's picture: all but the drums, whose card has none. */
const ROUND: readonly Choice[] = [...RECORDED.filter(({ name }) => name !== 'Drums'), ...SYNTHS];

/** The recorded instrument nearest to each family of `audio.voice`, but for the synths. */
const NEAREST: readonly string[] = [
    'Piano', 'Piano', 'Electric piano', 'Pipe organ', 'Marimba', 'Tubular bells', 'Acoustic guitar', 'Bass',
    'Strings', 'Brass', 'Saxophone', 'Flute', 'Lead', 'Pad', 'Marimba', 'Kalimba',
];

/** The instrument after this one, or before it. A drawn voice goes on to the recording nearest to it. */
export function turned(kind: string, family: number, by: 1 | -1): Choice {
    const now = choiceOf(kind, family);
    const at = ROUND.findIndex(({ name }) => name === (now?.name ?? NEAREST[voiceFamilyOf(family)]));
    // One that is drawn stands just before what is nearest to it.
    return ROUND[(at + (now || by < 0 ? by : 0) + ROUND.length) % ROUND.length]!;
}

/** The bank General MIDI fonts keep their drum kits in. */
export const DRUM_BANK = 128;

const CATEGORY_LABELS: Readonly<Record<InstrumentCategory, string>> = {
    piano: 'Piano', strings: 'Strings', woodwinds: 'Woodwinds', brass: 'Brass', guitar: 'Guitar', bass: 'Bass', synth: 'Synth', percussion: 'Percussion', world: 'World',
};
const CATEGORY_ORDER: readonly InstrumentCategory[] = ['piano', 'strings', 'guitar', 'bass', 'woodwinds', 'brass', 'synth', 'percussion', 'world'];

/**
 * The picker of an `audio.soundfont`: the General MIDI programs grouped by
 * the catalogue's families, and the drum kit, filtered by a search.
 */
export function soundfontRows(query: string): PickerGroup[] {
    const groups: PickerGroup[] = [];
    for (const category of CATEGORY_ORDER) {
        const rows = GM_PROGRAMS
            .map((definition, program) => ({ definition, program }))
            .filter(({ definition }) => definition.category === category && matches(query, definition.name, category))
            .map(({ definition, program }): PickerRow => ({ key: definition.id, label: definition.name, sets: { bank: 0, preset: program } }));
        if (rows.length) groups.push({ label: CATEGORY_LABELS[category], rows });
    }
    if (matches(query, 'drum kit drums percussion standard')) {
        groups.push({ label: 'Drums', rows: [{ key: 'drums', label: 'Drum kit', hint: `bank ${DRUM_BANK}`, sets: { bank: DRUM_BANK, preset: 0 } }] });
    }
    return groups;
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
