/** The line a clip's gain follows: between its points, where the clip is cut, and in a trimmed one. */
import { describe, expect, it } from 'vitest';
import { partOfLine, swellAt } from '../envelope';
import { deleteRange, splitAt, splitRange, trimClip } from '../ops';
import type { Arrangement, ArrangementClip } from '../types';
import { applyVerbs, type Verb } from '../verbs';

const LINE = [{ tick: 960, gain: 0.125 }, { tick: 1920, gain: 1 }];
const clip: ArrangementClip = { id: 'c', sourceId: 's', startTick: 960, lengthTick: 3840, envelope: LINE, fadeIn: { lengthTick: 240 }, fadeOut: { lengthTick: 480 } };
const song: Arrangement = {
    name: 'Bent', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] },
    sources: { s: { id: 's', name: 'S', kind: 'midi', lengthTick: 3840, notes: [] } },
    tracks: [{ id: 't', ref: 't', clips: [clip] }],
};
let made = 0;
const mint = (prefix: string) => `${prefix}-${++made}`;
const clips = (verbs: Verb[]) => applyVerbs(song, verbs).next.tracks[0]!.clips.slice().sort((a, b) => a.startTick - b.startTick);

describe('the line of a clip\'s gain', () => {
    it('goes straight by the cube root, as it is drawn and heard', () => {
        expect(swellAt(LINE, 0)).toBe(0.125);
        expect(swellAt(LINE, 1440)).toBeCloseTo(0.75 ** 3);
        expect(swellAt(LINE, 3000)).toBe(1);
        expect(swellAt(undefined, 10)).toBe(1);
        // Two on one tick are a step.
        const step = [{ tick: 0, gain: 1 }, { tick: 960, gain: 1 }, { tick: 960, gain: 0.5 }];
        expect([swellAt(step, 959), swellAt(step, 960)]).toEqual([1, 0.5]);
    });

    it('is as loud at a cut as it was there', () => {
        expect(partOfLine(LINE, 1440, 3840)).toEqual([{ tick: 0, gain: expect.closeTo(0.75 ** 3) }, { tick: 480, gain: 1 }]);
        expect(partOfLine(LINE, 2400, 3840)).toEqual([{ tick: 0, gain: 1 }]);
        expect(partOfLine(LINE, 0, 480)).toEqual([{ tick: 480, gain: 0.125 }]);
        // Longer in front: it stays with the music.
        expect(partOfLine(LINE, -960, 3840)!.map(({ tick }) => tick)).toEqual([1920, 2880]);
    });

    it('stays with the music where a clip is trimmed, split or cut out of', () => {
        const [front] = clips(trimClip(song, ['c'], 'start', 960 + 1440).verbs);
        expect(front!.envelope).toEqual([{ tick: 0, gain: expect.closeTo(0.75 ** 3) }, { tick: 480, gain: 1 }]);
        const halves = clips(splitAt(song, ['c'], 960 + 1440, mint).verbs);
        expect(halves.map((half) => half.envelope!.map(({ tick }) => tick))).toEqual([[960, 1440], [0, 480]]);
        expect(swellAt(halves[0]!.envelope, 1440)).toBeCloseTo(swellAt(halves[1]!.envelope, 0));
        const around = clips(deleteRange(song, 960 + 1200, 960 + 1440, ['t'], mint).verbs);
        expect(around.map((part) => part.envelope!.at(-1)!.tick)).toEqual([1200, 480]);
        const back = applyVerbs(song, trimClip(song, ['c'], 'start', 2400).verbs);
        expect(applyVerbs(back.next, back.inverse).next.tracks[0]!.clips[0]).toEqual(clip);
    });

    it('leaves the fades at the clip\'s own ends', () => {
        const parts = clips(splitRange(song, 1920, 2880, ['t'], mint).verbs);
        expect(parts.map(({ fadeIn, fadeOut }) => [fadeIn?.lengthTick, fadeOut?.lengthTick])).toEqual([[240, undefined], [undefined, undefined], [undefined, 480]]);
        const [left, right] = clips(splitAt(song, ['c'], 2880, mint).verbs);
        expect([left!.fadeIn, right!.fadeOut]).toEqual([clip.fadeIn, clip.fadeOut]);
        // At the cut there is one of a millisecond, and no more.
        expect(left!.fadeOut!.lengthTick).toBeLessThan(5);
        expect(right!.fadeIn!.lengthTick).toBeLessThan(5);
    });
});
