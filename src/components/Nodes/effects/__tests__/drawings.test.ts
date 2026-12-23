import { describe, expect, it } from 'vitest';
import shipped from '../../../../core/__tests__/fixtures/kinds.json';
import type { Kind } from '../../../../core/protocol';
import { EFFECT_DRAWINGS, HEIGHT, WIDTH, type Values } from '../drawings';

const kindOf = (id: string) => (shipped as Kind[]).find((kind) => kind.id === id)!;
const portOf = (id: string, port: string) => kindOf(id).in.find((one) => one.name === port)!;
/** The inputs as a new node has them, but for `sets`. */
const values = (id: string, sets: Values = {}): Values => ({ ...Object.fromEntries(EFFECT_DRAWINGS[id]!.ports.map((port) => [port, Number(portOf(id, port).default)])), ...sets });
/** Every corner of what an effect can be set to, and how it starts. */
function corners(id: string): Values[] {
    const ends = EFFECT_DRAWINGS[id]!.ports.map((port) => [portOf(id, port).min!, portOf(id, port).max!].map((value) => [port, value] as const));
    const all = ends.reduce<(readonly [string, number])[][]>((sets, two) => sets.flatMap((set) => two.map((one) => [...set, one])), [[]]);
    return [values(id), ...all.map((set) => Object.fromEntries(set))];
}

describe.each(Object.keys(EFFECT_DRAWINGS))('the drawing of %s', (id) => {
    const drawing = EFFECT_DRAWINGS[id]!;

    it('shows every number the kind has', () => {
        const numbers = kindOf(id).in.filter((port) => port.flow === 'value' && port.type === 'number').map((port) => port.name);
        expect([...drawing.ports].sort()).toEqual(numbers.sort());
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

describe('the filter', () => {
    const filter = EFFECT_DRAWINGS['audio.filter']!;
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
    const delay = EFFECT_DRAWINGS['audio.delay']!;
    const heard = (sets: Values) => delay.paths(delay.pose(values('audio.delay', sets))).body.split('Z').filter((one) => !/^M\S+ 52L.* 52L/.test(one) && one).length;
    expect(heard({ feedback: 0 })).toBe(1);
    expect(heard({ feedback: 0.9 })).toBeGreaterThan(5);
});

it('a distortion that sounds is the sound itself, as high as it is loud', () => {
    const distortion = EFFECT_DRAWINGS['audio.distortion']!;
    const pose = distortion.pose(values('audio.distortion'));
    const lowest = (peak: number) => Math.min(...distortion.paths(pose, { peak, wave: [0, 1, 0, -1] }).line.slice(1).split('L').map((point) => Number(point.split(' ')[1])));
    expect(lowest(1)).toBeCloseTo(distortion.beads[0]!.at(pose)[1], 1);
    expect(lowest(0.5)).toBeGreaterThan(lowest(1));
    // Silence is no sound to draw.
    expect(distortion.paths(pose, { peak: 0, wave: [] })).toEqual(distortion.paths(pose));
});
