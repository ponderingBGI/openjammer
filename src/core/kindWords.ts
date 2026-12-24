/**
 * What people call the things the engine has, for the field on the canvas: a
 * musician types "mic", "drums" or "tempo", not the name a kind was given.
 * Each word names its kind as its own name does (`Action.aka`), so Enter adds
 * it. A word that fits several kinds names each of them.
 */

import { INSTRUMENT_DEFINITIONS } from '../audio/instrumentCatalog';
import type { Action, ActionCtx } from '../store/commandRegistry';
import { familyOf } from './coreInstruments';
import { VOICE_FAMILIES } from './liveFaces';

/** By kind, separated by commas: a word can be two. */
const WORDS: Readonly<Record<string, string>> = {
    'audio.in': 'sound in, mic, input, line in, vocals, singing',
    'audio.out': 'sound out, output, headphones, master',
    'audio.poly': 'synthesizer, synthesiser, instrument',
    'keys.in': 'keyboard',
    'timeline.track': 'new track',
    'midi.in': 'midi keyboard, controller, launchpad',
    'audio.gain': 'volume, loudness, louder, quieter, softer, fader, boost, amplifier',
    'audio.mix': 'mixer, blend sounds, sum',
    'audio.pan': 'panning, balance, left, right',
    'audio.crossfade': 'crossfader, dj, fader, blend, transition',
    'audio.decks': 'dj mixer, dj, crossfader, transition, blend, decks, mix songs, next song',
    'audio.vocoder': 'robot voice, talkbox, talking synth, daft punk',
    'audio.width': 'stereo, wide',
    'audio.delay': 'echo, dub, slapback, tape echo',
    'audio.reverb': 'room, hall, space, ambience',
    'audio.convolution': 'impulse response, cabinet, room',
    'audio.distortion': 'overdrive, fuzz, drive, saturation, amp',
    'audio.filter': 'eq, equalizer, equaliser, wah, high pass, highpass, band pass, low cut, high cut, bass boost, treble, tone',
    'audio.lowpass': 'low pass, muffle, warm',
    'audio.chorus': 'thicken, detune, ensemble, vibrato, juno, dimension, doubler',
    'audio.flanger': 'flange, jet, whoosh',
    'audio.phaser': 'phase, phasing, swirl, rotary, leslie, univibe',
    'audio.tremolo': 'auto pan, autopan, trance gate, chopper, stutter, pulsing',
    'audio.compressor': 'compression, compress, punch, glue, leveler, sustain pedal, dynamics',
    'audio.duck': 'sidechain, side chain, ducking, pump, pumping, ducker',
    'audio.limiter': 'maximizer, loud, dynamics',
    'audio.multiply': 'ring modulator, vca',
    'audio.subtract': 'minus, difference',
    'audio.sweep': 'auto wah',
    'audio.envelope': 'envelope follower',
    'audio.looper': 'loop pedal, loop station, loops, overdub, live looping',
    'audio.recorder': 'recording, tape',
    'audio.tuner': 'tune, tuning, guitar tuner, pitch, in tune, chromatic tuner',
    'audio.sample': 'sound file, audio file, one shot, wav, mp3',
    'audio.player': 'song, track, deck, dj, playback, backing track, play along, music file, loop, turntable, cdj, mp3, flac',
    'audio.sampler': 'mpc, pads, chop, slice',
    'audio.soundfont': 'sf2, drum kit, orchestra, general midi',
    'audio.sine': 'oscillator, tone, sub',
    'audio.saw': 'oscillator',
    'audio.drums': 'drum kit, drum machine, kick, snare, hi hat, hihat, cymbal, clap, beat, 808, 909',
    'audio.string': 'string, harp, acoustic guitar, electric guitar',
    'audio.voice': 'voice, instrument',
    'audio.click': 'metronome, click track, count in',
    'note.steps': 'sequencer, step sequencer, pattern, melody, beat',
    'note.arp': 'arpeggiator, arpeggio, arpeggios',
    'note.chord': 'chords, harmony, harmonizer, one finger chords, triad, chord player',
    'note.sing': 'hum, voice to notes, audio to midi',
    'note.range': 'split, split keyboard, keyboard split, zone, octave, octave up, octave down, transpose, capo, pitch up, pitch down',
    'ctl.transport': 'clock',
    'ctl.scale': 'scale, map',
    'ctl.lfo': 'modulation, wobble',
    'ctl.pulse': 'beat, trigger',
    'picture.file': 'picture, image, jpg, png',
    'picture.average': 'average, brightness',
    'picture.fill': 'fill, colour, gradient',
    'picture.pick': 'pick, slideshow',
    'picture.same': 'same, difference',
    'picture.out': 'screen, display, projector, visuals',
    'picture.plasma': 'visuals, animation',
    'picture.text': 'words, title, subtitles, caption, lettering, neon',
    'text.lyrics': 'lyrics, karaoke, teleprompter, song words, lrc',
    'video.in': 'webcam, camera, live video, obs, resolume, touchdesigner, vj',
    'video.out': 'live video, screen share, obs, resolume, touchdesigner, vj, stream',
    'dataset.add': 'training set, photos',
    'colour.mix': 'color, light',
    'colour.hsv': 'color, light',
};

const listed = (words: string) => words.split(',').map((word) => word.trim());

/** What people call a kind, beside its name. */
export const wordsForKind = (kind: string): string[] => (WORDS[kind] ? listed(WORDS[kind]) : []);

/** The kind that plays an instrument by its family, with no file to load. */
const VOICE = 'audio.voice';
/** What people call a family, beside its name and the catalogue's instruments. */
const FAMILY_WORDS: Readonly<Record<string, string>> = {
    'Electric piano': 'e-piano, rhodes, wurlitzer',
    Organ: 'hammond',
    Mallet: 'mallets, vibes',
    Bell: 'bells',
    Pluck: 'guitar, plucked',
    Bass: 'bass guitar, electric bass, synth bass',
    Strings: 'orchestra, string section',
    Brass: 'horn, horns',
    Reed: 'sax, saxophone, woodwinds',
    Pad: 'pads, choir, ambient',
};

/** The action that adds an instrument, by its family. */
export const instrumentActionId = (family: number) => `node.add.instrument.${family}`;

/**
 * One action per instrument the engine plays by itself, named after it: "Add
 * Piano". Found by the name of every instrument the catalogue has that it
 * stands for ("trumpet" is Brass). Its first family, plain synth keys, is what
 * the kind itself adds.
 */
export function instrumentActions(add: (kind: string, sets: ReadonlyMap<string, number>, ctx?: ActionCtx) => void): Action[] {
    const played = VOICE_FAMILIES.map((): string[] => []);
    for (const definition of INSTRUMENT_DEFINITIONS) played[familyOf(definition)]!.push(definition.name.toLowerCase());
    return VOICE_FAMILIES.map((name, family): Action => ({
        id: instrumentActionId(family),
        kind: VOICE,
        title: `Add ${name}`,
        group: 'Instruments',
        aka: [...listed(FAMILY_WORDS[name] ?? name), ...played[family]!],
        targets: ['global', 'canvasPoint', 'selection'],
        surfaces: ['palette'],
        run: (ctx) => add(VOICE, new Map([['family', family]]), ctx),
    })).slice(1);
}
