import { describe, expect, it } from 'vitest';
import { boundTo, ownDoes, readDoes, writeDoes } from '../does';
import { joined, readMap, writeMap } from '../controls';
import { readSource, type Control } from '../devices';
import { MINILAB_3 } from '../minilab3';
import library from '../library.json';

describe('what the buttons of a device press', () => {
    it('is read and written as it was, without what is not understood', () => {
        expect(writeDoes(readDoes('play=107, loop=n40@10;section.verse-2=n41|49@10 far=n200 x =3 Up=4'))).toBe('play=107 loop=n40@10 section.verse-2=n41|49@10');
    });

    it('is one button for a pad, one pad for a button, and none once it is said again', () => {
        const does = readDoes('play=107 loop=n40|48@10');
        expect(writeDoes(boundTo(does, 'record', 'n40|48@10'))).toBe('play=107 record=n40|48@10');
        expect(writeDoes(boundTo(does, 'play', 'n36|44@10'))).toBe('play=n36|44@10 loop=n40|48@10');
        expect(writeDoes(boundTo(does, 'loop', 'n48@10'))).toBe('play=107');
    });

    it('is its own transport where the device has one, of controls it has', () => {
        const devices = [...(library as unknown as Array<{ id: string; controls: Control[]; besides?: string[] }>), MINILAB_3];
        const has = devices.filter(({ id }) => ownDoes(id));
        expect(has).toHaveLength(9);
        for (const { id, controls, besides = [] } of has) for (const source of readDoes(ownDoes(id)).values()) {
            const { what, number, channel } = readSource(source)!;
            const same = [...controls.map(([, , other]) => other), ...besides].some((other) => {
                const read = readSource(other);
                return read?.what === what && read.number === number && read.channel === channel;
            });
            expect(same, `${id} ${source}`).toBe(true);
        }
    });
});

describe('a pad on a switch', () => {
    const controls: Control[] = [['pad', '1', 'n36|44@10'], ['knob', '1', '74']];
    const join = (output: string, flips: boolean) => writeMap(joined({ controls, map: new Map(), output, first: -1, input: { name: 'mute', min: 0, max: 1, now: 0, flips }, read: () => false })!.map);

    it('changes it with each press, and a knob or what a pedal does stays as it is held', () => {
        expect(join('p1', true)).toBe('p1=n36|44@10t~0 p1!');
        expect(join('p1', false)).toBe('p1=n36|44@10~0 p1!');
        expect(join('k1', true)).toBe('k1=74~0 k1!');
        expect(writeMap(readMap('p1=n36|44@10t:1..0~1 b1=20t'))).toBe('p1=n36|44@10t:1..0~1 b1=20t');
    });
});
