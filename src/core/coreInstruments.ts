/**
 * The Instrument card's voice picker on the core: the old app's catalogue of
 * instruments (`audio/instrumentCatalog.ts`) mapped onto the constants of the
 * kinds that play them.
 *
 * - `audio.voice` plays sixteen drawn families (`family` 0 to 15). A catalogue
 *   instrument plays the family the old app drew it with
 *   (`resolveVoiceFamily`, as the importer maps an old node), so "Church
 *   Organ" sets `family` to the organ. Several instruments share a family:
 *   the picker lists the families and finds them by any instrument's name.
 * - `audio.soundfont` plays a preset of a SoundFont. The catalogue's General
 *   MIDI instruments are the 128 programs of bank 0 in order, so an
 *   instrument is `bank=0 preset=<program>`; the old app's own presets (the
 *   grand piano, the plucked guitars, the harp) are the General MIDI program
 *   nearest to them, and the drum kits are bank 128.
 *
 * Pure data and functions; the face is `CoreLiveFaces.tsx`.
 */

import { INSTRUMENT_DEFINITIONS, type InstrumentCategory, type InstrumentDefinition } from '../audio/instrumentCatalog';
import { resolveVoiceFamily, type VoiceFamily } from '../audio/voiceFamily';
import { VOICE_FAMILIES } from './liveFaces';

/** The families of `audio.voice` by the words `resolveVoiceFamily` gives, in the order of `family`. */
const FAMILY_WORDS: readonly VoiceFamily[] = ['keys', 'piano', 'epiano', 'organ', 'mallet', 'bell', 'pluck', 'bass', 'strings', 'brass', 'reed', 'flute', 'lead', 'pad', 'percussion', 'world'];

/** The `family` an `audio.voice` plays a catalogue instrument with. */
export function familyOf(definition: Pick<InstrumentDefinition, 'id' | 'name' | 'category'>): number {
    const at = FAMILY_WORDS.indexOf(resolveVoiceFamily(definition.id, definition.name, definition.category));
    return at < 0 ? 0 : at;
}

/** The families grouped as a player looks for them, in the picker's order. */
export const FAMILY_GROUPS: ReadonlyArray<{ label: string; families: readonly number[] }> = [
    { label: 'Keys', families: [0, 1, 2, 3] },
    { label: 'Mallets and bells', families: [4, 5] },
    { label: 'Plucked', families: [6, 7] },
    { label: 'Orchestra', families: [8, 9, 10, 11] },
    { label: 'Synth', families: [12, 13] },
    { label: 'Other', families: [14, 15] },
];

/** One row of the picker: what it says and what choosing it sets. */
export interface PickerRow {
    key: string;
    label: string;
    /** What it plays, said beside it: the family, or nothing when the label is it. */
    hint?: string;
    /** The constants choosing it sets. */
    sets: Readonly<Record<string, number>>;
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

/**
 * The picker of an `audio.voice`: the sixteen families, grouped; with a
 * search, the families whose name holds it and then every catalogue
 * instrument whose name does, each saying the family it plays.
 */
export function voiceRows(query: string): PickerGroup[] {
    const groups: PickerGroup[] = [];
    for (const group of FAMILY_GROUPS) {
        const rows = group.families
            .filter((family) => !query.trim() || matches(query, VOICE_FAMILIES[family]!, FAMILY_WORDS[family]!))
            .map((family): PickerRow => ({ key: `family:${family}`, label: VOICE_FAMILIES[family]!, sets: { family } }));
        if (rows.length) groups.push({ label: group.label, rows });
    }
    if (query.trim()) {
        const found = INSTRUMENT_DEFINITIONS.filter((definition) => matches(query, definition.name, definition.category));
        if (found.length) {
            groups.push({
                label: 'Instruments',
                rows: found.map((definition): PickerRow => {
                    const family = familyOf(definition);
                    return { key: definition.id, label: definition.name, hint: VOICE_FAMILIES[family], sets: { family } };
                }),
            });
        }
    }
    return groups;
}

/** The General MIDI instruments of the catalogue, in program order: the presets of bank 0. */
export const GM_PROGRAMS: readonly InstrumentDefinition[] = INSTRUMENT_DEFINITIONS.filter((definition) => definition.id.startsWith('gm-'));

/** The old app's own presets, by the General MIDI program nearest to each. */
const OWN_PRESETS: Readonly<Record<string, number>> = {
    'salamander-piano': 0,
    'karplus-nylon': 24,
    'karplus-acoustic': 25,
    'karplus-electric': 27,
    'karplus-harp': 46,
};

/** The bank General MIDI fonts keep their drum kits in. */
export const DRUM_BANK = 128;

/** The bank and preset of a SoundFont that a catalogue instrument is, or `null` for one with none. */
export function presetOf(id: string): { bank: number; preset: number } | null {
    const program = GM_PROGRAMS.findIndex((definition) => definition.id === id);
    if (program >= 0) return { bank: 0, preset: program };
    const own = OWN_PRESETS[id];
    return own === undefined ? null : { bank: 0, preset: own };
}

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

/** The family an `audio.voice` plays for a `family` value, as the kind reads it: rounded, wrapped round the sixteen. */
export function voiceFamilyOf(value: number): number {
    return Number.isFinite(value) ? Math.max(0, Math.trunc(value + 0.5)) % VOICE_FAMILIES.length : 0;
}

/** The bank or preset an `audio.soundfont` plays for a value, as the kind reads it: cut to a whole number, within its range. */
export function soundfontNumberOf(value: number, max: number): number {
    return Number.isFinite(value) ? Math.min(max, Math.max(0, Math.trunc(value))) : 0;
}

/** Whether a row is what a node plays now. */
export function isCurrent(row: PickerRow, values: Readonly<Record<string, number>>): boolean {
    return Object.entries(row.sets).every(([port, value]) => values[port] === value);
}
