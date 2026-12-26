/**
 * What a thing on the canvas is, as somebody looks for it who does not know
 * its name: "instruments", and in those "brass". One path for each kind, said
 * here and nowhere else: the search goes by it, and so does an assistant.
 */

import type { Kind } from './protocol';
import { recordedOf } from './recorded';

/** A family by the name it is shown with, and what else it is called. */
export interface Family { id: string; name: string; words: readonly string[]; kinds?: string; features?: readonly string[] }

/** The instruments, as a player looks for them. `kinds`: the last words of their ids; `features`: what a plugin says it is. */
export const INSTRUMENTS: readonly Family[] = [
    { id: 'keyboards', name: 'Keyboards', words: ['pianos', 'organs'], kinds: 'piano electric-piano electric-grand organ pipe-organ harpsichord audio.organ' },
    { id: 'guitars', name: 'Guitars', words: ['guitar'], kinds: 'acoustic-guitar nylon-guitar guitar' },
    { id: 'basses', name: 'Bass', words: ['basses'], kinds: 'bass double-bass synth-bass' },
    { id: 'strings', name: 'Strings', words: ['bowed'], kinds: 'strings violin cello pizzicato harp synth-strings' },
    { id: 'brass', name: 'Brass', words: ['horns'], kinds: 'brass trumpet french-horn synth-brass' },
    { id: 'winds', name: 'Winds', words: ['woodwinds', 'woodwind', 'wind'], kinds: 'flute clarinet oboe saxophone harmonica' },
    { id: 'mallets', name: 'Mallets', words: ['bells', 'chimes'], kinds: 'vibraphone marimba glockenspiel tubular-bells kalimba' },
    { id: 'synths', name: 'Synths', words: ['synthesizers', 'synthesisers'], kinds: 'synth synth-lead synth-pad synth-pluck audio.synth audio.pluck audio.string audio.saw audio.sine audio.noise', features: ['synthesizer', 'FM', 'virtual', 'analog'] },
    { id: 'drums', name: 'Drums', words: ['percussion', 'beats', 'kits'], kinds: 'drums brushes drum-machine audio.drummachine', features: ['drum', 'drum-machine'] },
    { id: 'samplers', name: 'Samplers', words: ['sampling'], kinds: 'audio.sampler audio.multisample audio.slicer audio.soundfont audio.sample', features: ['sampler'] },
    { id: 'loops', name: 'Loops and songs', words: ['loopers', 'players'], kinds: 'audio.looper audio.player audio.decks audio.recorder audio.click' },
];

/** What is done to a sound. */
export const EFFECTS: readonly Family[] = [
    { id: 'space', name: 'Space', words: ['reverbs', 'delays', 'echoes'], kinds: 'reverb delay convolution', features: ['reverb', 'delay'] },
    { id: 'drive', name: 'Drive', words: ['distortions', 'saturation'], kinds: 'distortion crush multiply', features: ['distortion'] },
    { id: 'tone', name: 'Tone', words: ['eqs', 'filters', 'equalizers'], kinds: 'eq filter lowpass isolator sweep', features: ['equalizer', 'filter'] },
    { id: 'dynamics', name: 'Dynamics', words: ['compressors', 'limiters', 'loudness'], kinds: 'compressor limiter duck master', features: ['compressor', 'limiter', 'de-esser', 'noise-reduction', 'expander', 'gate', 'transient-shaper'] },
    { id: 'movement', name: 'Movement', words: ['modulation'], kinds: 'chorus flanger phaser tremolo repeat brake', features: ['chorus', 'flanger', 'phaser', 'tremolo', 'rotary', 'granular'] },
    { id: 'pitch', name: 'Pitch and voice', words: ['vocal effects', 'voice effects', 'tuning'], kinds: 'tune pitch vocoder tuner', features: ['pitch-shifter', 'pitch-correction', 'frequency-shifter'] },
    { id: 'stereo', name: 'Stereo', words: ['width'], kinds: 'pan width widen mono' },
    { id: 'mixing', name: 'Mixing', words: ['utilities', 'meters'], kinds: 'gain crossfade switch subtract envelope', features: ['mixing', 'mastering', 'analyzer', 'utility', 'multi-effects'] },
];

const table = (families: readonly Family[], where: string, prefix: string) =>
    new Map(families.flatMap(({ id, kinds = '' }) => kinds.split(' ').filter(Boolean).map((kind) => [kind.includes('.') ? kind : `${prefix}.${kind}`, `${where}/${id}`] as const)));
const BY_KIND = new Map([...table(INSTRUMENTS, 'instruments', 'instrument'), ...table(EFFECTS, 'effects', 'audio')]);

/** As they are named above: a piano before a noise. */
const ORDER = new Map([...BY_KIND.keys()].map((kind, at) => [kind, at]));
export const orderOf = (kind: string | undefined): number => ORDER.get(kind ?? '') ?? ORDER.size;

/** By what its id begins with, where the kind itself says nothing nearer. */
const BY_PREFIX: Readonly<Record<string, string>> = {
    instrument: 'instruments', audio: 'effects/mixing', keys: 'io', midi: 'io', note: 'notes', ctl: 'control',
    text: 'pictures', colour: 'pictures', picture: 'pictures', video: 'pictures', light: 'pictures', comfy: 'pictures', caption: 'pictures', dataset: 'pictures', lora: 'pictures',
};
/** What a sound comes in and goes out by. */
const IN_AND_OUT = new Set(['audio.in', 'audio.out', 'audio.cue', 'audio.talkback', 'audio.send']);

/** Where a kind is looked for: `instruments/brass`. */
export function placeOf(kind: Pick<Kind, 'id' | 'plugin'>): string {
    const { id, plugin } = kind;
    if (IN_AND_OUT.has(id)) return 'io';
    const said = BY_KIND.get(id);
    if (said) return said;
    if (plugin) {
        const features = plugin.features ?? [];
        const [where, families] = plugin.instrument ? ['instruments', INSTRUMENTS] as const : ['effects', EFFECTS] as const;
        const family = families.find((one) => one.features?.some((feature) => features.includes(feature)));
        return family ? `${where}/${family.id}` : where;
    }
    return BY_PREFIX[id.slice(0, Math.max(0, id.indexOf('.')))] ?? (recordedOf(id) ? 'instruments' : 'tools');
}
