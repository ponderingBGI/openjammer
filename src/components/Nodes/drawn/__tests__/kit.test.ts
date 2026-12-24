import { describe, expect, it } from 'vitest';
import { KIT, KIT_HEIGHT, KIT_WIDTH, KitMotion, leaning, letterAt, pieceOf, recordedKey, recordedPieceOf, under } from '../kit';

const named = (name: string) => KIT.findIndex((one) => one.name === name);
const run = (motion: KitMotion, seconds: number) => {
    let moving = true;
    for (let at = 0; at < seconds && moving; at += 1 / 60) moving = motion.step(1 / 60);
    return moving;
};

describe('a drum kit seen from above', () => {
    it('has every drum whole on the card, and none under another', () => {
        KIT.forEach((one, i) => {
            expect(Math.min(one.x - one.r, one.y - one.r, KIT_WIDTH - one.x - one.r, KIT_HEIGHT - one.y - one.r), one.name).toBeGreaterThan(0);
            for (const other of KIT.slice(i + 1)) expect(Math.hypot(one.x - other.x, one.y - other.y), `${one.name} and ${other.name}`).toBeGreaterThan(one.r + other.r - 2);
        });
    });

    it('is struck where the hand is: harder in the middle, and a rim, an open hat and a bell are places of their own', () => {
        const snare = KIT[named('Snare')]!;
        const middle = under(snare.x, snare.y)!;
        expect(middle).toMatchObject({ key: 38, edge: false, velocity: 1 });
        expect(under(snare.x + 15, snare.y)!.velocity).toBeLessThan(0.8);
        expect(under(snare.x + 25, snare.y)).toMatchObject({ key: 37, edge: true });
        const hat = KIT[named('Hi-hat')]!;
        expect([under(hat.x, hat.y)!.key, under(hat.x, hat.y - 22)!.key]).toEqual([42, 46]);
        const ride = KIT[named('Ride')]!;
        expect([under(ride.x, ride.y)!.key, under(ride.x + 24, ride.y)!.key]).toEqual([56, 51]);
        expect(under(KIT_WIDTH / 2, 82)).toBeNull();
    });

    it('shows every key on the drum that the engine plays for it', () => {
        const name = (key: number) => `${KIT[pieceOf(key).piece]!.name}${pieceOf(key).edge ? ' edge' : ''}`;
        expect([36, 37, 38, 39, 42, 46, 41, 45, 48, 49, 51, 54, 56].map(name)).toEqual([
            'Kick', 'Snare edge', 'Snare', 'Clap', 'Hi-hat', 'Hi-hat edge', 'Low tom', 'Mid tom', 'High tom', 'Crash', 'Ride edge', 'Shaker', 'Ride',
        ]);
        // Out of that range each octave is a kit of its own.
        expect([60, 62, 63, 66, 70, 24, 71].map(name)).toEqual(['Kick', 'Snare', 'Clap', 'Hi-hat', 'Shaker', 'Kick', 'Crash']);
        for (let key = 0; key < 128; key++) expect(pieceOf(key).piece, `key ${key}`).toBeGreaterThanOrEqual(0);
    });
});

it('a letter stands on what it strikes, whole on the card, and none on another', () => {
    const at = [36, 38, 42, 46, 39, 41, 45, 48, 49, 51].map((key) => ({ key, ...letterAt(key) }));
    at.forEach(({ key, x, y }, i) => {
        expect(Math.min(x, y, KIT_WIDTH - x, KIT_HEIGHT - y), `${key}`).toBeGreaterThan(8);
        for (const other of at.slice(i + 1)) expect(Math.max(Math.abs(x - other.x), Math.abs(y - other.y)), `${key} and ${other.key}`).toBeGreaterThan(14);
        if (key !== 39) expect(under(x, y)!.piece, `${key}`).toBe(pieceOf(key).piece);
    });
});

describe('the recorded kit', () => {
    it('has a sound where every drum is struck, and shows it on that drum', () => {
        KIT.forEach((one, i) => {
            for (const [key, edge] of [[one.middle, false], [one.edge, true]] as const) {
                if (key === undefined) continue;
                expect(recordedPieceOf(recordedKey(key)), one.name).toEqual({ piece: i, edge });
            }
        });
    });

    it('shows the hand drums it has, and nothing for a key it is silent on', () => {
        expect(KIT[recordedPieceOf(60)!.piece]!.name).toBe('High tom');
        expect([20, 71, 78, 90].map(recordedPieceOf)).toEqual([null, null, null, null]);
    });
});

describe('a kit that is hit', () => {
    it('lights the drum and dips it, further the harder it is, and comes to rest', () => {
        const kick = named('Kick');
        const dip = (velocity: number) => {
            const motion = new KitMotion();
            motion.hit(kick, false, velocity, 1);
            let most = 0;
            for (let i = 0; i < 12; i++) { motion.step(1 / 60); most = Math.max(most, motion.pieces[kick]!.swing); }
            expect(motion.pieces[named('Snare')]!.lit).toBe(0);
            expect(run(motion, 6)).toBe(false);
            expect(motion.pieces[kick]).toMatchObject({ swing: 0, lit: 0, ripple: 1 });
            return most;
        };
        expect(dip(1)).toBeGreaterThan(dip(0.4) * 2);
        expect(dip(1)).toBeLessThan(0.12);
    });

    it('is lit for as long as it rings, and longer with a longer decay', () => {
        const after = (piece: string, longer: number) => {
            const motion = new KitMotion();
            motion.hit(named(piece), false, 1, longer);
            run(motion, 0.4);
            return motion.pieces[named(piece)]!.lit;
        };
        expect(after('Crash', 1)).toBeGreaterThan(after('Snare', 1) * 10);
        expect(after('Crash', 2)).toBeGreaterThan(after('Crash', 1));
    });

    it('swings an open hat and hardly a closed one', () => {
        const most = (edge: boolean) => {
            const motion = new KitMotion();
            motion.hit(named('Hi-hat'), edge, 1, 1, [0.4, 0.4]);
            let far = 0;
            for (let i = 0; i < 30; i++) { motion.step(1 / 60); far = Math.max(far, Math.abs(motion.pieces[named('Hi-hat')]!.swing)); }
            return far;
        };
        expect(most(true)).toBeGreaterThan(most(false) * 4);
    });

    it('leans a cymbal towards the stick: narrower that way, its dome moved there', () => {
        const crash = KIT[named('Crash')]!;
        const { disc, dome } = leaning(crash, { swing: 0.5, at: [0, 0.8], lit: 0, edge: false, ripple: 1 });
        const [a, , , d] = disc.slice('matrix('.length).split(' ').map(Number);
        expect(a).toBe(1);
        expect(d).toBeLessThan(0.95);
        expect(dome[1]).toBeGreaterThan(crash.y + 2);
        expect(leaning(crash, { swing: 0, at: [0, 0.8], lit: 0, edge: false, ripple: 1 }).dome).toEqual([crash.x, crash.y]);
    });

    it('has settled after the long step that ends a rest, however often it was struck meanwhile', () => {
        const motion = new KitMotion();
        for (let hit = 0; hit < 200; hit++) motion.hit(named('Kick'), false, 1, 1);
        motion.step(20);
        expect(Math.abs(motion.pieces[named('Kick')]!.swing)).toBeLessThan(0.01);
    });
});
