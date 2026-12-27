import { describe, expect, it } from 'vitest';
import shipped from '../../../../core/__tests__/fixtures/kinds';
import type { Kind } from '../../../../core/protocol';
import { HEIGHT, WIDTH, type Values } from '../drawing';
import { DRAWINGS } from '../drawings';
import { EFFECTS } from '../effects';
import { folded, pictured } from '../../../../core/liveFaces';

const kindOf = (id: string) => (shipped as Kind[]).find((kind) => kind.id === id)!;
const portOf = (id: string, port: string) => kindOf(id).in.find((one) => one.name === port)!;
/** The inputs as a new node has them, but for `sets`. */
const values = (id: string, sets: Values = {}): Values => ({ ...Object.fromEntries(DRAWINGS[id]!.ports.map((port) => [port, Number(portOf(id, port).default)])), ...sets });
/** Every corner of what a card can be set to, and how it starts. */
function corners(id: string): Values[] {
    const ends = DRAWINGS[id]!.ports.map((port) => [portOf(id, port).min!, portOf(id, port).max!].map((value) => [port, value] as const));
    const all = ends.reduce<(readonly [string, number])[][]>((sets, two) => sets.flatMap((set) => two.map((one) => [...set, one])), [[]]);
    return [values(id), ...all.map((set) => Object.fromEntries(set))];
}

describe.each(Object.keys(DRAWINGS))('the drawing of %s', (id) => {
    const drawing = DRAWINGS[id]!;

    it('shows numbers of the kind, an effect all it has', () => {
        const numbers = kindOf(id).in.filter((port) => port.flow === 'value' && port.type === 'number');
        expect(numbers.map((port) => port.name)).toEqual(expect.arrayContaining([...drawing.ports]));
        // One that chooses from a list, as a scale, is read on the card.
        if (id in EFFECTS) expect(drawing.ports).toEqual(expect.arrayContaining(numbers.filter((port) => !port.choices).map((port) => port.name)));
    });

    it('says so where the sound that comes out changes its paths: only then is it drawn again for each', () => {
        const pose = drawing.pose(values(id));
        const sounding = drawing.paths(pose, { peak: 0.37, wave: [0, 1, 0.2, -0.6, 0.1, -1, 0] });
        expect(JSON.stringify(sounding) !== JSON.stringify(drawing.paths(pose))).toBe(drawing.drawsSound === true);
    });

    it('has the dials of what its beads turn in the fold, and only of what it shows', () => {
        const turned = drawing.beads.flatMap((bead) => [bead.x?.port, bead.y?.port]).filter((port) => port !== undefined);
        const said = kindOf(id).in.map((port) => port.name).filter((port) => pictured(id, port));
        expect(said).toEqual(expect.arrayContaining(turned));
        expect(drawing.ports).toEqual(expect.arrayContaining(said));
        for (const port of turned) expect(folded(id, port)).toBe(true);
    });

    it('is whole at every end of every input, with its beads in sight', () => {
        for (const one of corners(id)) {
            const pose = drawing.pose(one);
            expect(pose.every(Number.isFinite), JSON.stringify(one)).toBe(true);
            for (const path of Object.values(drawing.paths(pose))) expect(path, JSON.stringify(one)).not.toMatch(/NaN|Infinity/);
            for (const bead of drawing.beads) {
                const [x, y] = bead.at(pose);
                expect(x).toBeGreaterThan(0);
                expect(x).toBeLessThan(WIDTH);
                expect(y).toBeGreaterThan(0);
                expect(y).toBeLessThan(HEIGHT);
            }
        }
    });

    it('has a bead go where the hand puts it', () => {
        const start = values(id);
        for (const bead of drawing.beads) {
            const [x, y] = bead.at(drawing.pose(start));
            const hand = [bead.x ? x + 12 : x, bead.y ? y - 5 : y] as const;
            const next = { ...start, ...(bead.x ? { [bead.x.port]: bead.x.value(hand[0], start) } : {}), ...(bead.y ? { [bead.y.port]: bead.y.value(hand[1], start) } : {}) };
            const at = bead.at(drawing.pose(next));
            expect(at[0]).toBeCloseTo(hand[0], 5);
            expect(at[1]).toBeCloseTo(hand[1], 5);
        }
    });
});

describe('the EQ', () => {
    const eq = DRAWINGS['audio.eq']!;
    const curve = (sets: Values) => eq.paths(eq.pose(values('audio.eq', sets))).line.slice(1).split('L').map((point) => Number(point.split(' ')[1]));

    it('is a straight line when nothing is lifted, and goes through a bead alone in the middle', () => {
        expect(new Set(curve({}))).toEqual(new Set([HEIGHT / 2]));
        const [, y] = eq.beads[1]!.at(eq.pose(values('audio.eq', { mid: 9 })));
        expect(Math.min(...curve({ mid: 9 }))).toBeCloseTo(y, 0);
    });

    it('lifts the left side with low and the right side with high', () => {
        const line = curve({ low: 12, high: -12 });
        expect(line[4]).toBeLessThan(HEIGHT / 2 - 20);
        expect(line.at(-4)).toBeGreaterThan(HEIGHT / 2 + 20);
    });
});

describe('the filter', () => {
    const filter = DRAWINGS['audio.filter']!;
    /** How high the curve is at each place, from its line. */
    const heights = (sets: Values) => {
        const points = filter.paths(filter.pose(values('audio.filter', sets))).line.slice(1).split('L').map((point) => point.split(' ').map(Number));
        return (x: number) => points.reduce((near, point) => (Math.abs(point[0]! - x) < Math.abs(near[0]! - x) ? point : near))[1]!;
    };

    it('lets through what its mode lets through', () => {
        const at = (mode: number) => { const h = heights({ mode, cutoff: 1000 }); return [h(10), h(WIDTH / 2 + 20), h(WIDTH - 10)].map((y) => (y > HEIGHT ? 'gone' : 'there')); };
        expect(at(0)).toEqual(['there', 'there', 'gone']);
        expect(at(1)).toEqual(['gone', 'there', 'there']);
        expect(at(2)[1]).toBe('there');
        const notch = heights({ mode: 3, cutoff: 1000 });
        const [x] = filter.beads[0]!.at(filter.pose(values('audio.filter', { cutoff: 1000 })));
        expect(notch(x)).toBeGreaterThan(HEIGHT);
        expect(notch(10)).toBeLessThan(HEIGHT / 2);
    });

    it('has the bead on the curve, however sharp it is', () => {
        for (const resonance of [0.1, 0.707, 20]) {
            const [x, y] = filter.beads[0]!.at(filter.pose(values('audio.filter', { resonance })));
            expect(heights({ resonance })(x)).toBeCloseTo(y, 1);
        }
    });
});

it('a delay with no feedback has one echo', () => {
    const delay = DRAWINGS['audio.delay']!;
    const heard = (sets: Values) => delay.paths(delay.pose(values('audio.delay', sets))).body.split('Z').filter((one) => !/^M\S+ 52L.* 52L/.test(one) && one).length;
    expect(heard({ feedback: 0 })).toBe(1);
    expect(heard({ feedback: 0.9 })).toBeGreaterThan(5);
});

it('a distortion that sounds is the sound itself, as high as it is loud', () => {
    const distortion = DRAWINGS['audio.distortion']!;
    const pose = distortion.pose(values('audio.distortion'));
    const lowest = (peak: number) => Math.min(...distortion.paths(pose, { peak, wave: [0, 1, 0, -1] }).line.slice(1).split('L').map((point) => Number(point.split(' ')[1])));
    expect(lowest(1)).toBeCloseTo(distortion.beads[0]!.at(pose)[1], 1);
    expect(lowest(0.5)).toBeGreaterThan(lowest(1));
    // Silence is no sound to draw.
    expect(distortion.paths(pose, { peak: 0, wave: [] })).toEqual(distortion.paths(pose));
});

describe('what moves by itself', () => {
    const ways = (id: string, sets: Values) => DRAWINGS[id]!.paths(DRAWINGS[id]!.pose(values(id, sets)));
    /** How high a line is at its places, the first line of several. */
    const ups = (line: string) => line.slice(1).split('M')[0]!.split('L').map((point) => Number(point.split(' ')[1]));

    it('has more waves the faster it is, and is flat when it goes nowhere', () => {
        const turns = (rate: number) => ups(ways('audio.chorus', { rate }).line).filter((y, i, all) => i > 0 && i < all.length - 1 && y < all[i - 1]! && y <= all[i + 1]!).length;
        expect(turns(8)).toBeGreaterThan(turns(0.5));
        for (const id of ['audio.chorus', 'audio.flanger', 'audio.phaser', 'audio.tremolo']) expect(new Set(ups(ways(id, { depth: 0 }).line)).size, id).toBe(1);
    });

    it('draws a flanger as the chorus it is made of', () => {
        const inside = { delay: 0.002, rate: 0.2, depth: 0.8, feedback: 0.6 };
        // Far closer to the sound than a chorus, so it is drawn larger.
        expect(ups(ways('audio.chorus', inside).line)[0]).toBeGreaterThan(ups(ways('audio.flanger', {}).line)[0]!);
    });
});

describe('the compressor', () => {
    const { pose, paths, beads } = DRAWINGS['audio.compressor']!;
    const read = (sets: Values) => paths(pose(values('audio.compressor', sets))).line.slice(1).split('L').map((point) => point.split(' ').map(Number) as [number, number]);

    it('leaves a sound as it came with a ratio of 1', () => {
        const levels = new Set(read({ ratio: 1 }).map(([, y]) => y));
        expect(levels.size).toBe(2);
    });

    it('brings the loud and the soft closer the harder it presses, and catches later with a slow attack', () => {
        const between = (sets: Values) => { const line = read(sets); return line[0]![1] - line.find(([x]) => x === 136)![1]; };
        expect(between({ ratio: 20 })).toBeLessThan(between({ ratio: 2 }));
        const caught = (attack: number) => beads[1]!.at(pose(values('audio.compressor', { attack })))[0];
        expect(caught(0.1)).toBeGreaterThan(caught(0.001));
    });
});

describe('a note', () => {
    const { pose, beads } = DRAWINGS['audio.poly']!;
    const peak = (sets: Values) => beads[0]!.at(pose(values('audio.poly', sets)));

    it('stands higher the louder it is, and rises later the slower it is', () => {
        expect(peak({ level: 0.8 })[1]).toBeLessThan(peak({ level: 0.2 })[1]);
        expect(peak({ attack: 2 })[0]).toBeGreaterThan(peak({ attack: 0.01 })[0]);
    });

    it('has the wave of the synthesizer as it slides from one to the next, rounder with its filter closed', () => {
        const { pose } = DRAWINGS['audio.synth']!;
        // The first eight tones, as parts of the first.
        const tones = (sets: Values) => { const made = pose(values('audio.synth', { cutoff: 20000, ...sets })).slice(5, 13); return made.map((tone) => Math.round((100 * tone) / made[0]!)); };
        expect(tones({ wave: 0 })).toEqual([100, 0, 0, 0, 0, 0, 0, 0]);
        expect(tones({ wave: 2 }).slice(0, 4)).toEqual([100, 50, 33, 25]);
        expect(tones({ wave: 3 }).slice(0, 4)).toEqual([100, 0, 33, 0]);
        expect(tones({ wave: 2.5 })[1]).toBe(25);
        expect(tones({ wave: 2, cutoff: 500 })[1]).toBeLessThan(35);
    });

    it('is another wave for another voice', () => {
        const { pose, paths } = DRAWINGS['audio.voice']!;
        const waves = new Set(Array.from({ length: 16 }, (_, family) => paths(pose(values('audio.voice', { family }))).line));
        expect(waves.size).toBe(16);
    });
});
