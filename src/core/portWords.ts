/**
 * What a person reads of a port: its name as words, and the few values that
 * are a word and not a number. The names in a patch never change for it.
 */

/** Names whose words alone say too little, or whose parts are short for something. */
const NAMES: Readonly<Record<string, string>> = { w: 'Width', h: 'Height', bpm: 'Tempo', tempo: 'Transport tempo', freq: 'Frequency', per_bar: 'Beats', count_in: 'Count-in', dataset: 'Data set', said: 'Message', sacn: 'sACN', 'art-net': 'Art-Net' };
const SHORT = new Set(['cc', 'cfg', 'rgb', 'rgbw', 'rms', 'url']);

/** A port's name as words: `first_frame` is "First frame", `image2` "Image 2". */
export function portWords(name: string): string {
    if (Object.hasOwn(NAMES, name)) return NAMES[name]!;
    const words = name.replace(/([a-z]{3})(\d+)$/, '$1 $2').split('_').map((word) => (SHORT.has(word) ? word.toUpperCase() : word)).join(' ');
    return words.charAt(0).toUpperCase() + words.slice(1);
}

/** What a dial is called where its port's name says too little, by `<kind>.<input>`. */
const DIALS: Readonly<Record<string, string>> = { 'audio.synth.range': 'Bend range', 'ctl.morph.at': 'Fader', 'light.out.makes': 'Channels', 'light.out.first': 'Address', 'light.out.over': 'As', 'light.show.change': 'New colours' };
export const dialWords = (kind: string, port: string): string => DIALS[`${kind}.${port}`] ?? portWords(port);

/** What the least value of an input stands for, by `<kind>.<input>`, where its README gives that a meaning of its own. */
const LEAST: Readonly<Record<string, string>> = {
    'keys.in.channel': 'all',
    'midi.in.channel': 'all',
    'audio.looper.length': 'free',
    'audio.player.loop': 'off',
    'audio.player.bpm': 'found',
    'audio.player.first': 'found',
    'audio.player.cue': 'first beat',
    'ctl.transport.count_in': 'off',
    'light.out.lamps': 'all',
    'light.out.apart': 'none between',
    'light.show.change': 'never',
    'light.show.singer': 'none',
    'picture.shape.sides': 'circle',
    ...Object.fromEntries(['picture.resize', 'picture.openai', 'picture.comfyui'].flatMap((kind) => [[`${kind}.width`, 'auto'], [`${kind}.height`, 'auto']])),
    ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`note.steps.s${i + 1}`, 'rest'])),
};
export const leastWord = (kind: string, port: string): string | undefined => LEAST[`${kind}.${port}`];

/** Inputs that hold a key, read as its note: 60 is C4. */
const KEYS = new Set(['note.range.low', 'note.range.high', ...Array.from({ length: 8 }, (_, i) => `note.steps.s${i + 1}`)]);
export const isKey = (kind: string, port: string): boolean => KEYS.has(`${kind}.${port}`);

/** Whether a value that chooses is a switch: `choices=off,on`. */
export const isSwitch = (choices: readonly string[] | undefined): boolean => choices?.length === 2 && choices[0] === 'off' && choices[1] === 'on';

/** Which choice a number stands for. */
export const choiceAt = (choices: readonly string[], value: number): number => Math.min(choices.length - 1, Math.max(0, Math.round(value) || 0));

/** An output as a hover word says it: `keys.sustain` is "keys, sustain". */
export function refWords(ref: string): string {
    const dot = ref.lastIndexOf('.');
    return `${ref.slice(0, dot)}, ${portWords(ref.slice(dot + 1)).toLowerCase()}`;
}
