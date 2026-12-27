/** The recorded instruments as the things they are, by their kind. A synth has no body: it is drawn as the sound it makes (`note.ts`). */

import type { Body } from './body';
import { neckOf } from './neck';
import { barsOf, harpOf, keysOf, tinesOf } from './row';
import { harmonica, tubeOf } from './tube';

const GUITAR = [40, 45, 50, 55, 59, 64];
const STRUM = [45, 52, 57, 60, 64, 69];
const VIOLIN = [55, 62, 69, 76];
/** A viola's: in the middle of what a string section plays. */
const SECTION = [48, 55, 62, 69];
const GRAND = [60, 64, 67, 72, 76, 72, 67, 64];
const LOW = [28, 35, 40, 43];
const PHRASE = [67, 72, 74, 76, 74, 72];

export const BODIES: Readonly<Record<string, Body>> = {
    'instrument.piano': keysOf('strings', GRAND),
    'instrument.electric-grand': keysOf('strings', GRAND),
    'instrument.harpsichord': keysOf('strings', GRAND, ['ebony', 'ivory']),
    'instrument.electric-piano': keysOf('tines', GRAND),
    'instrument.pipe-organ': keysOf('pipes', GRAND),
    'instrument.acoustic-guitar': neckOf({ open: GUITAR, made: 'hole', frets: true, chords: true, tune: STRUM }),
    'instrument.nylon-guitar': neckOf({ open: GUITAR, made: 'hole', frets: true, chords: true, tune: STRUM }),
    'instrument.guitar': neckOf({ open: GUITAR, made: 'pickups', frets: true, chords: true, tune: STRUM }),
    'instrument.bass': neckOf({ open: [28, 33, 38, 43], made: 'pickups', frets: true, tune: LOW }),
    'instrument.double-bass': neckOf({ open: [28, 33, 38, 43], made: 'fholes', tune: LOW }),
    'instrument.strings': neckOf({ open: SECTION, made: 'fholes', bow: true, tune: [55, 64, 72, 71] }),
    'instrument.violin': neckOf({ open: VIOLIN, made: 'fholes', bow: true, tune: [67, 74, 79, 76] }),
    'instrument.cello': neckOf({ open: [36, 43, 50, 57], made: 'fholes', bow: true, tune: [48, 55, 60, 59] }),
    'instrument.pizzicato': neckOf({ open: SECTION, made: 'fholes', tune: [55, 64, 67, 72] }),
    'instrument.harp': harpOf(48, 22, [48, 55, 60, 64, 67, 72, 76, 79, 84]),
    'instrument.marimba': barsOf({ low: 48, count: 15, long: 1, short: 0.62, wide: 13, tune: [48, 55, 60, 64, 67, 72] }),
    'instrument.vibraphone': barsOf({ low: 60, count: 15, long: 0.92, short: 0.55, wide: 12, tune: [60, 67, 71, 74, 79, 83] }),
    'instrument.glockenspiel': barsOf({ low: 60, count: 15, long: 0.76, short: 0.42, wide: 9, tune: [72, 76, 79, 84, 79, 76] }),
    'instrument.tubular-bells': barsOf({ low: 60, count: 12, long: 1, short: 0.6, wide: 8, hang: true, tune: [76, 72, 74, 67] }),
    'instrument.kalimba': tinesOf(60, 17, [60, 64, 67, 72, 76, 79, 84]),
    'instrument.flute': tubeOf({ low: 60, count: 15, bore: [13, 13], bell: 0, tune: PHRASE }),
    'instrument.clarinet': tubeOf({ low: 52, count: 15, bore: [11, 13], bell: 12, tune: PHRASE }),
    'instrument.oboe': tubeOf({ low: 59, count: 15, bore: [8, 14], bell: 10, tune: PHRASE }),
    'instrument.saxophone': tubeOf({ low: 48, count: 15, bore: [8, 24], bell: 18, tune: PHRASE }),
    'instrument.harmonica': harmonica([60, 64, 67, 72, 74, 71]),
    'instrument.trumpet': tubeOf({ low: 55, count: 15, bore: [6, 9], bell: 25, valves: true, tune: PHRASE }),
    'instrument.brass': tubeOf({ low: 48, count: 15, bore: [7, 14], bell: 22, valves: true, tune: PHRASE }),
    'instrument.french-horn': tubeOf({ low: 48, count: 15, bore: [5, 9], bell: 27, valves: true, tune: PHRASE }),
};
