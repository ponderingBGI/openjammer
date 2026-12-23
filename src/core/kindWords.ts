/**
 * What people call the things the engine has, for the field on the canvas: a
 * musician types "mic", "drums" or "tempo", not the name a kind was given.
 * Each word names its kind as its own name does (`Action.aka`), so Enter adds
 * it. A word that fits several kinds names each of them.
 */

import type { Action, ActionCtx } from '../store/commandRegistry';
import { recordedOf, SYNTHS, wordsOf, type Choice } from './recorded';

/** By kind, separated by commas: a word can be two. */
const WORDS: Readonly<Record<string, string>> = {
    'audio.in': 'sound in, mic, input, line in, vocals, singing',
    'audio.out': 'sound out, output, headphones, master',
    'audio.poly': 'synthesizer, synthesiser',
    'keys.in': 'keyboard',
    'midi.in': 'midi keyboard, controller, launchpad',
    'audio.gain': 'volume, loudness, fader, boost, amplifier',
    'audio.mix': 'mixer, blend sounds, sum',
    'audio.pan': 'panning, balance, left, right',
    'audio.crossfade': 'crossfader, dj, fader, blend, transition',
    'audio.vocoder': 'robot voice, talkbox, talking synth, daft punk',
    'audio.width': 'stereo, wide',
    'audio.delay': 'echo, dub',
    'audio.reverb': 'room, hall, space, ambience',
    'audio.convolution': 'impulse response, cabinet, room',
    'audio.distortion': 'overdrive, fuzz, drive, saturation, amp',
    'audio.filter': 'eq, equalizer, equaliser, wah, high pass, highpass, band pass',
    'audio.lowpass': 'low pass, muffle, warm',
    'audio.limiter': 'compressor, maximizer, loud',
    'audio.multiply': 'ring modulator, multiply, vca',
    'audio.subtract': 'minus, difference',
    'audio.sweep': 'auto wah',
    'audio.envelope': 'envelope follower, sidechain',
    'audio.looper': 'loop pedal, loop station, loops, overdub',
    'audio.recorder': 'recording, tape',
    'audio.sample': 'sound file, audio file, one shot, wav, mp3',
    'audio.sampler': 'mpc, pads, chop',
    'audio.soundfont': 'sf2, general midi',
    'audio.sine': 'oscillator, tone, sub',
    'audio.saw': 'oscillator',
    'audio.string': 'string, karplus',
    'audio.click': 'metronome, click track, count in',
    'note.steps': 'sequencer, step sequencer, pattern, melody, beat',
    'note.arp': 'arpeggiator, arpeggio, arpeggios',
    'note.sing': 'hum, voice to notes, audio to midi',
    'ctl.transport': 'tempo, bpm, clock, metronome',
    'ctl.scale': 'scale, map',
    'note.range': 'split, keyboard split, zone, octave',
    'ctl.lfo': 'modulation, wobble, vibrato, tremolo',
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

/** What people call a kind, beside its name: a recorded instrument by the one table of them (`recorded.ts`). */
export function wordsForKind(kind: string): readonly string[] {
    const recorded = recordedOf(kind);
    if (recorded) return wordsOf(recorded);
    return WORDS[kind] ? listed(WORDS[kind]) : [];
}

/** The instruments that are synths and no recordings: "Add Lead", "Add Pad". In the field only: a menu has the kinds. */
export function instrumentActions(add: (choice: Choice, ctx?: ActionCtx) => void): Action[] {
    return SYNTHS.map((choice): Action => ({
        id: `node.add.instrument.${choice.name.toLowerCase()}`,
        title: `Add ${choice.name}`,
        group: 'Instruments',
        aka: wordsOf(choice),
        targets: ['global', 'canvasPoint', 'selection'],
        run: (ctx) => add(choice, ctx),
    }));
}
