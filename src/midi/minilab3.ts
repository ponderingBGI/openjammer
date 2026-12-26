/**
 * The Arturia MiniLab 3, as PonderingBGI drew it from the real one: 355 by
 * 220 mm, every control where it is on the device. Places are in pixels of
 * that drawing, 650 by 400.
 *
 * The unit has two modes a player changes with Shift and pad 3, and says by
 * itself in neither which it is in. Its knobs and faders send other numbers in
 * each: the first is its Arturia mode (its manual, 5.4), the second its DAW
 * mode (Arturia's own scripts for Logic and FL Studio). The second number of a
 * pad is its bank B.
 */

import type { Control, ControlType, Device } from './devices';

export const WIDTH = 650;
export const HEIGHT = 400;

const at = (type: ControlType, label: string, source: string, x: number, y: number, w: number, h: number): Control =>
    [type, label, source, ...[x, y, w, h].map((n) => (n / WIDTH) * 100)] as unknown as Control;

const KNOBS = ['74|86', '71|87', '76|89', '77|90', '93|110', '18|111', '19|116', '16|117'];
const FADERS = ['82|14', '83|15', '85|30', '17|31'];

export const MINILAB_3: Device = {
    id: 'arturia-minilab3',
    name: 'Arturia MiniLab 3',
    ports: ['minilab\\s*3(?!7)'],
    prefer: ['midi'],
    avoid: ['din', 'thru', 'mcu', 'alv'],
    height: (HEIGHT / WIDTH) * 100,
    width: WIDTH,
    look: 'minilab3',
    // The main knob turned with Shift, its click in both modes, and the pads as Loop, Stop, Play, Record and Tap.
    besides: ['29', '112', '113', '115', '118', '119', '27', '105', '106', '107', '108', '109'],
    printed: { 105: 'Loop', 106: 'Stop', 107: 'Play', 108: 'Record', 109: 'Tap' },
    controls: [
        at('wheel', 'Pitch', 'bend', 15, 57, 33, 118),
        at('wheel', 'Mod', '1', 52, 57, 33, 118),
        at('knob', 'Main', '28|114r2', 110, 58, 40, 40),
        ...KNOBS.map((source, i) => at('knob', String(i + 1), source, 177 + (i % 4) * 49.9, 11 + Math.floor(i / 4) * 52, 44, 44)),
        ...FADERS.map((source, i) => at('fader', String(i + 1), source, 418.5 + i * 59.85, 15, 36, 85)),
        ...Array.from({ length: 8 }, (_, i) => at('pad', String(i + 1), `n${36 + i}|${44 + i}@10`, 110 + i * 67.86, 133, 45, 45)),
        at('keys', 'Keys', 'keys48-72', 20, 217, 610, 160),
    ],
};
