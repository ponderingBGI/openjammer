/**
 * What plays an instrument, in one table: the instruments that ship
 * (`core/kinds/instrument.*`) by the names people have for them, and which of
 * them plays each program of General MIDI. Most are recordings; the synths, the
 * organ and the drum machine are worked out as they play.
 *
 * Every way in reads it: the words typed on the canvas (`kindWords.ts`), the
 * picker on a card (`coreInstruments.ts`), a MIDI file (`song/dropNotes.ts`),
 * an old project (`importOld.ts`) and the assistant (`ai/ask/patchText.ts`).
 */

import { INSTRUMENT_DEFINITIONS, type InstrumentDefinition } from '../audio/instrumentCatalog';

/** One thing to choose as an instrument: a kind and what is set on it. */
export interface Choice {
    kind: string;
    name: string;
    sets: Readonly<Record<string, number>>;
}

export interface Recorded extends Choice {
    /** The lowest and the highest key it plays, as its README says. Any other plays the nearest recording or octave. */
    keys: readonly [low: number, high: number];
    /** The family of `audio.voice` whose wave its picture is made of. */
    family: number;
    /** Whether a note of it dies away while its key is held: one that is struck or plucked. */
    dies: boolean;
    /** What else people call it, separated by commas. */
    words: string;
}

export const VOICE = 'audio.voice';
const DRUMS = 'instrument.drums';
/** The kits: each key is a drum of its own, and the card is hit. */
export const DRUM_KITS: ReadonlySet<string> = new Set([DRUMS, 'instrument.drum-machine']);

type Row = readonly [id: string, name: string, keys: readonly [number, number], family: number, words: string, sets?: Readonly<Record<string, number>>];

/** Every key: it is no recording. */
const ALL: readonly [number, number] = [0, 127];

/** By family, as a player looks for them. */
const FAMILIES: ReadonlyArray<{ label: string; dies: boolean; rows: readonly Row[] }> = [
    {
        label: 'Keys', dies: true, rows: [
            ['piano', 'Piano', [21, 108], 1, 'grand piano, upright piano, instrument'],
            ['electric-piano', 'Electric piano', [28, 103], 2, 'e-piano, ep, rhodes, wurlitzer, wurli, suitcase'],
            ['electric-grand', 'Electric grand', [21, 108], 1, 'cp80, cp-80'],
            ['organ', 'Organ', ALL, 3, 'hammond, b3, tonewheel, jazz organ, rock organ, gospel organ'],
            ['pipe-organ', 'Pipe organ', [24, 100], 3, 'church organ'],
            ['harpsichord', 'Harpsichord', [23, 87], 6, 'cembalo, spinet'],
        ],
    },
    {
        label: 'Guitar and bass', dies: true, rows: [
            ['acoustic-guitar', 'Acoustic guitar', [38, 90], 6, 'steel guitar, folk guitar, plucked, mandolin'],
            ['nylon-guitar', 'Nylon guitar', [38, 90], 6, 'classical guitar, spanish guitar, ukulele'],
            ['guitar', 'Electric guitar', [36, 90], 6, 'clean guitar, strat, telecaster'],
            ['bass', 'Bass', [23, 72], 7, 'bass guitar, electric bass, bassline, bass line'],
            ['double-bass', 'Double bass', [23, 67], 7, 'upright bass, contrabass, basses, stand-up bass, standup bass, acoustic bass, jazz bass'],
        ],
    },
    {
        label: 'Strings', dies: false, rows: [
            ['strings', 'Strings', [26, 100], 8, 'orchestra, string section, ensemble, celli'],
            ['violin', 'Violin', [52, 100], 8, 'fiddle'],
            ['pizzicato', 'Pizzicato', [26, 100], 6, 'pizz, plucked strings'],
            ['harp', 'Harp', [23, 104], 6, 'lyre'],
        ],
    },
    {
        label: 'Brass', dies: false, rows: [
            ['brass', 'Brass', [28, 90], 9, 'horns, horn section'],
            ['trumpet', 'Trumpet', [50, 87], 9, 'cornet, flugelhorn, bugle'],
            ['french-horn', 'French horn', [30, 80], 9, 'horn'],
        ],
    },
    {
        label: 'Winds', dies: false, rows: [
            ['flute', 'Flute', [57, 98], 11, 'woodwinds'],
            ['clarinet', 'Clarinet', [47, 93], 10, 'woodwinds, winds'],
            ['oboe', 'Oboe', [55, 92], 10, 'woodwinds'],
            ['saxophone', 'Saxophone', [43, 89], 10, 'sax, woodwinds'],
            ['harmonica', 'Harmonica', [45, 99], 3, 'mouth organ, blues harp'],
        ],
    },
    {
        label: 'Mallets', dies: true, rows: [
            ['vibraphone', 'Vibraphone', [48, 96], 4, 'vibes, mallets'],
            ['marimba', 'Marimba', [36, 96], 4, 'mallets'],
            // It sounds two octaves above what is written for it: the middle of a keyboard plays it.
            ['glockenspiel', 'Glockenspiel', [76, 111], 5, 'glock, celeste, mallets', { transpose: 24 }],
            ['tubular-bells', 'Tubular bells', [57, 79], 5, 'chimes'],
            ['kalimba', 'Kalimba', [48, 96], 4, 'thumb piano, mbira'],
        ],
    },
    {
        label: 'Synths', dies: false, rows: [
            ['synth', 'Synth', ALL, 0, 'synthesizer, synthesiser, analog synth, poly synth'],
            ['synth-bass', 'Synth bass', ALL, 7, 'acid bass, sub bass, 808 bass, bassline, bass line, moog'],
            ['synth-lead', 'Lead', ALL, 12, 'synth lead'],
            ['synth-pad', 'Pad', ALL, 13, 'pads, ambient, synth pad'],
            ['synth-pluck', 'Synth pluck', ALL, 6, 'pluck'],
            ['synth-brass', 'Synth brass', ALL, 9, 'synth horns'],
            ['synth-strings', 'Synth strings', ALL, 8, 'string machine, solina'],
        ],
    },
    {
        label: 'Drums', dies: true, rows: [
            ['drums', 'Drums', [22, 81], 14, 'drum kit, drum rack, kit, acoustic drums, kick, snare, hi hat, hihat, beat, drum loop, percussion, perc, hat, tom, ride, crash, cymbal, congas, bongos'],
            ['drum-machine', 'Drum machine', ALL, 14, '808, 909, beat maker, make a beat, electronic drums, synth drums, clap, techno, trap'],
        ],
    },
];

/** Those that are held by their key though the others of their family are not, or the other way round. */
const APART: Readonly<Record<string, boolean>> = { organ: false, 'pipe-organ': false, pizzicato: true, harp: true, 'synth-pluck': true };

/** The instruments, grouped as a player looks for them. */
export const RECORDED_FAMILIES: ReadonlyArray<{ label: string; choices: readonly Recorded[] }> = FAMILIES.map(({ label, dies, rows }) => ({
    label,
    choices: rows.map(([id, name, keys, family, words, sets = {}]) => ({ kind: `instrument.${id}`, name, sets, keys, family, dies: APART[id] ?? dies, words })),
}));

export const RECORDED: readonly Recorded[] = RECORDED_FAMILIES.flatMap(({ choices }) => choices);

const BY_KIND = new Map(RECORDED.map((one) => [one.kind, one]));

/** The instrument of the table a kind is, if it is one. */
export const recordedOf = (kind: string | undefined): Recorded | undefined => BY_KIND.get(kind ?? '');

/** What played before these did: it plays on in the songs that have it, and nobody is offered it. */
export const OLDER_KINDS: ReadonlySet<string> = new Set([VOICE, 'audio.drums', 'audio.poly']);

/** What plays each program of General MIDI, eight to a line: by the last word of its kind. */
const GENERAL_MIDI: readonly string[] = `
    piano piano electric-grand piano electric-piano electric-piano harpsichord harpsichord
    glockenspiel glockenspiel glockenspiel vibraphone marimba marimba tubular-bells harpsichord
    organ organ organ pipe-organ pipe-organ harmonica harmonica harmonica
    nylon-guitar acoustic-guitar guitar guitar guitar guitar guitar guitar
    double-bass bass bass bass bass bass synth-bass synth-bass
    violin strings strings strings strings pizzicato harp marimba
    strings strings synth-strings synth-strings strings strings strings strings
    trumpet brass brass trumpet french-horn brass synth-brass synth-brass
    saxophone saxophone saxophone saxophone oboe oboe saxophone clarinet
    flute flute flute flute flute flute flute flute
    synth-lead synth-lead synth-lead synth-lead synth-lead synth-lead synth-lead synth-lead
    synth-pad synth-pad synth-brass synth-pad synth-pad synth-pad synth-pad synth-pad
    synth-pad synth-pad synth-pluck synth-pad synth-pad synth-pad synth-pad synth-pad
    acoustic-guitar acoustic-guitar acoustic-guitar harp kalimba oboe violin oboe
    glockenspiel vibraphone vibraphone marimba drums marimba drum-machine drums
    drums drums drums drums drums drums drums drums
`.trim().split(/\s+/);

const choiceNamed = (id: string): Choice => recordedOf(`instrument.${id}`)!;

/** What plays a program of General MIDI, 0 to 127. */
export const playsProgram = (program: number): Choice => choiceNamed(GENERAL_MIDI[program] ?? 'piano');

/** What plays the drum channel. */
export const DRUM_KIT: Recorded = recordedOf(DRUMS)!;

/** The programs of General MIDI as the catalogue names them, in order. */
export const GM_PROGRAMS: readonly InstrumentDefinition[] = INSTRUMENT_DEFINITIONS.filter(({ id }) => id.startsWith('gm-'));

/** The old app's own instruments, beside General MIDI's. */
const OWN: Readonly<Record<string, string>> = {
    'salamander-piano': 'piano', 'karplus-acoustic': 'acoustic-guitar', 'karplus-electric': 'guitar', 'karplus-nylon': 'nylon-guitar', 'karplus-harp': 'harp',
};

/** What plays an instrument an old project names: by its place in General MIDI, or by a word in its name; a piano when nothing is known of it. */
export function playsOld(instrumentId: string): Choice {
    const program = GM_PROGRAMS.findIndex(({ id }) => id === instrumentId);
    if (program >= 0) return playsProgram(program);
    if (OWN[instrumentId]) return choiceNamed(OWN[instrumentId]);
    return playsNamed(instrumentId) ?? choiceNamed('piano');
}

/** What a word in a name says plays it, if any does. */
export function playsNamed(name: string): Choice | undefined {
    const said = ` ${name.toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `;
    // The longest word that is in it: an "electric piano" is no piano.
    return RECORDED
        .flatMap((choice) => wordsOf(choice).map((word) => ({ choice, word })))
        // One or several of them: violins, horns.
        .filter(({ word }) => ['', 's'].some((more) => said.includes(` ${word.replace(/[^a-z0-9]+/g, ' ')}${more} `)))
        .sort((a, b) => b.word.length - a.word.length)[0]?.choice;
}

const listed = (words: string) => words.split(',').map((word) => word.trim());

/** How many programs are instruments: the last eight are a helicopter, applause and the like. */
const NOISES = 120;

/** What people call each choice: its name, its words, and the programs of General MIDI it plays that nobody else has the name of. */
const WORDS: ReadonlyMap<string, readonly string[]> = (() => {
    const own = RECORDED.map(({ name, words }) => ({ name, words: [name.toLowerCase(), ...listed(words)] }));
    const taken = new Set(own.flatMap(({ words }) => words));
    return new Map(own.map(({ name, words }) => [
        name,
        [...words, ...GM_PROGRAMS.slice(0, NOISES).flatMap((program, at) => {
            const called = program.name.toLowerCase();
            return playsProgram(at).name === name && !taken.has(called) ? [called] : [];
        })],
    ]));
})();

export const wordsOf = ({ name }: Choice): readonly string[] => WORDS.get(name) ?? [];

/** A choice as the patch writes the kind of a node and what is set on it. */
export const written = ({ kind, sets }: Pick<Choice, 'kind' | 'sets'>): string => [kind, ...Object.entries(sets).map(([port, value]) => `${port}=${value}`)].join(' ');

/**
 * A choice that plays these keys: moved by the octaves that bring the most of
 * them where it has a sound, the fewest there are. A bassoon's low notes are
 * heard an octave up and not left out.
 */
export function reaching(choice: Choice, keys: readonly number[]): Choice {
    const recorded = recordedOf(choice.kind);
    if (!recorded || DRUM_KITS.has(recorded.kind)) return choice;
    const [low, high] = recorded.keys;
    const heard = (by: number) => keys.filter((key) => key + by >= low && key + by <= high).length;
    const best = [0, 12, -12, 24, -24, 36, -36, 48, -48].reduce((least, by) => (heard(by) > heard(least) ? by : least));
    return { ...choice, sets: best ? { transpose: best } : {} };
}
