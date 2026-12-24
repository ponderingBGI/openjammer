/**
 * What people call the things the engine has, for the field on the canvas: a
 * musician types "mic", "drums" or "tempo", not the name a kind was given.
 * Each word names its kind as its own name does (`Action.aka`), so Enter adds
 * it. A word that fits several kinds names each of them.
 */

import { recordedOf, wordsOf } from './recorded';

/** By kind, separated by commas: a word can be two. */
const WORDS: Readonly<Record<string, string>> = {
    'audio.in': 'sound in, mic, input, line in, vocals, singing, record voice, record vocals, record singing, record guitar, record an instrument',
    'audio.out': 'sound out, output, headphones, master',
    'audio.synth': 'oscillators, ladder filter, analog synth',
    'audio.organ': 'drawbars, tonewheel',
    'keys.in': 'keyboard',
    'timeline.track': 'new track',
    'midi.in': 'midi keyboard, controller, launchpad, connect keyboard, plug in keyboard',
    'audio.gain': 'volume, loudness, louder, quieter, softer, turn up, turn down, fader, boost, amplifier',
    'audio.mix': 'mixer, blend sounds, sum',
    'audio.pan': 'panning, balance, left, right',
    'audio.crossfade': 'crossfader, dj, fader, blend, transition',
    'audio.isolator': 'isolator, kill, bass kill, three band',
    'audio.tune': 'autotune, auto-tune, pitch correction, sing in tune, vocal tuning, melodyne, t-pain',
    'audio.vocoder': 'robot voice, talkbox, talk box, talking synth, daft punk',
    'audio.width': 'stereo, wide',
    'audio.delay': 'echo, dub, slapback, tape echo',
    'audio.reverb': 'room, hall, space, ambience',
    'audio.convolution': 'impulse response, cabinet, room',
    'audio.distortion': 'overdrive, fuzz, drive, saturation, amp, guitar amp',
    'audio.filter': 'wah, high pass, highpass, band pass, low cut, high cut, tone',
    'audio.eq': 'equalizer, equaliser, bass boost, treble, middle, tone, parametric, channel eq',
    'audio.pitch': 'pitch shifter, pitch shift, octaver, octave pedal, octave up, octave down, whammy, harmonizer, transpose, detune',
    'audio.noise': 'white noise, pink noise, brown noise, hiss, static, wind, rain, sea, riser',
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
    'audio.sampler': 'mpc, pads',
    'audio.slicer': 'chop, slice, chopper, mpc, pads, break, breakbeat, sample chop',
    'audio.soundfont': 'sf2, general midi',
    'audio.sine': 'oscillator, tone, sub',
    'audio.saw': 'oscillator',
    'audio.string': 'string, karplus',
    'audio.click': 'metronome, click track, count in',
    'note.steps': 'sequencer, step sequencer, pattern, melody, beat, swing, groove, shuffle',
    'note.arp': 'arpeggiator, arpeggio, arpeggios',
    'note.chord': 'chords, harmony, harmonizer, one finger chords, triad, chord player',
    'note.sing': 'hum, voice to notes, audio to midi',
    'note.range': 'split, split keyboard, keyboard split, zone, octave, octave up, octave down, transpose, capo, pitch up, pitch down',
    'ctl.transport': 'clock',
    'ctl.scale': 'scale, map',
    'ctl.morph': 'fader, two moods, scenes, scene, crossfader, snapshot, macro, transition, octatrack',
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

/** What people call a kind, beside its name: an instrument by the one table of them (`recorded.ts`). */
export function wordsForKind(kind: string): readonly string[] {
    const recorded = recordedOf(kind);
    if (recorded) return wordsOf(recorded);
    return WORDS[kind] ? listed(WORDS[kind]) : [];
}
