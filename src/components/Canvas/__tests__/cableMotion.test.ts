import { useCanvasStore } from '../../../store/canvasStore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cableHang, cablePath, type CableLook } from '@openjammer/oj-ui';
import { CableMotion } from '../cableMotion';
import type { CableFeed, CableReading } from '../cableSignal';

let now = 0;
let frames: Array<FrameRequestCallback> = [];
let reduced = false;
const made: CableMotion[] = [];

beforeEach(() => {
    now += 100_000;
    frames = [];
    reduced = false;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('requestAnimationFrame', (call: FrameRequestCallback) => frames.push(call));
    vi.stubGlobal('matchMedia', () => ({ matches: reduced }));
});
afterEach(() => {
    for (const cable of made.splice(0)) cable.leave();
    useCanvasStore.setState({ zoom: 1 });
    run(3000);
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

/** Let time pass, a frame every 16 ms. Returns how many frames were asked for. */
function run(ms: number): number {
    let ran = 0;
    for (const until = now + ms; now < until; now += 16) {
        vi.advanceTimersByTime(16);
        const due = frames.splice(0);
        ran += due.length;
        for (const call of due) call(now);
    }
    return ran;
}

function cable() {
    const looks: CableLook[] = [];
    const motion = new CableMotion((look) => looks.push(look));
    made.push(motion);
    return { motion, looks, look: () => looks.at(-1)! };
}

function feed() {
    const listeners = new Set<(reading: CableReading) => void>();
    const source: CableFeed = { subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); } };
    return { source, listeners, say: (reading: CableReading) => { for (const listener of listeners) listener(reading); } };
}

const A = { x: 0, y: 0 };
const B = { x: 300, y: 0 };
const FAR = { x: 300, y: 200 };

describe('CableMotion', () => {
    it('is not drawn again while what is in it stands still', () => {
        const { motion, looks, look } = cable();
        const { source, say } = feed();
        motion.to(A, B);
        motion.follow([source]);
        run(2000);
        say({ carries: 'sound', peak: 0.5, wave: [0, 1, 0, -1, 0] });
        run(48);
        const { wire, line } = look();
        expect(wire).not.toBe(line);
        const drawn = looks.length;
        motion.step(now / 1000, 0, false, 1);
        const once = looks.length;
        motion.step(now / 1000, 0, false, 1);
        expect(once - drawn).toBeLessThan(2);
        expect(looks.length).toBe(once);
    });

    it('is not drawn at every frame where a wave would be a hair wide: it says how much it carries in a few steps', () => {
        useCanvasStore.setState({ zoom: 0.12 });
        const { motion, looks, look } = cable();
        const { source, say } = feed();
        motion.to(A, B);
        motion.follow([source]);
        run(100);
        const from = looks.length;
        for (let i = 0; i < 25; i++) {
            say({ carries: 'sound', peak: 0.3 + (i % 5) * 0.01, wave: [0, 1, 0, -1, 0] });
            run(40);
        }
        const drawn = looks.slice(from);
        expect(drawn.every(({ line, wire }) => wire === line)).toBe(true);
        expect(look().signal).toBeGreaterThan(0.5);
        expect(drawn.length).toBeLessThan(4);
        useCanvasStore.setState({ zoom: 1 });
        say({ carries: 'sound', peak: 0.3, wave: [0, 1, 0, -1, 0] });
        run(120);
        expect(look().wire).not.toBe(look().line);
    });

    it('is at rest when it is the first to come, and then asks for no frame', () => {
        const { motion, look } = cable();
        motion.to(A, B);
        expect(look()).toMatchObject({ line: cablePath(A, B), wire: cablePath(A, B), signal: 0 });
        run(100);
        expect(run(500)).toBe(0);
    });

    it('swings when a socket moves, stays in both sockets, and comes to rest', () => {
        const { motion, look, looks } = cable();
        motion.to(A, B);
        run(100);
        motion.to(A, FAR);
        expect(look().line).not.toBe(cablePath(A, FAR));
        const from = looks.length;
        run(5000);
        expect(looks.slice(from).every((one) => one.line.startsWith('M 0 0 ') && one.line.endsWith(' 300 200'))).toBe(true);
        expect(new Set(looks.slice(from).map((one) => one.line)).size).toBeGreaterThan(20);
        expect(look().line).toBe(cablePath(A, FAR));
        expect(run(500)).toBe(0);
    });

    it('takes real sockets measured before the first frame for where it came to', () => {
        const { motion, look } = cable();
        motion.to(A, B);
        motion.to({ x: 10, y: 40 }, FAR);
        expect(look().line).toBe(cablePath({ x: 10, y: 40 }, FAR));
    });

    it('goes on swinging, with its sound, where another let go of it', () => {
        const sound = feed();
        const hand = cable();
        hand.motion.follow([sound.source]);
        hand.motion.to(A, B);
        run(100);
        sound.say({ carries: 'sound', peak: 0.5, wave: Array.from({ length: 64 }, (_, i) => Math.sin(i)) });
        run(400);
        hand.motion.to(A, FAR);
        const swinging = hand.look().line;
        hand.motion.leave();
        const plugged = cable();
        plugged.motion.follow([sound.source]);
        plugged.motion.to(A, FAR);
        expect(plugged.look().line).toBe(swinging);
        expect(plugged.look().signal).toBeGreaterThan(0.5);
    });

    it('falls into place when it comes to cables that hang there already', () => {
        const first = cable();
        first.motion.to(A, B);
        run(1000);
        const { motion, look } = cable();
        motion.to({ x: 0, y: 500 }, { x: 300, y: 500 });
        expect(look().line).toBe('M 0 500 C 100 500, 200 500, 300 500');
        run(5000);
        expect(look().line).toBe(cablePath({ x: 0, y: 500 }, { x: 300, y: 500 }));
    });

    it('hangs at once when it comes in a crowd, as when a song opens, and out of sight', () => {
        const first = cable();
        first.motion.to(A, B);
        run(1000);
        const place = (i: number) => [{ x: 0, y: i * 10 }, { x: 300, y: i * 10 }] as const;
        const crowd = Array.from({ length: 40 }, (_, i) => {
            const come = cable();
            come.motion.to(...place(i));
            return come;
        });
        expect(crowd[0]!.look().line).not.toBe(cablePath(...place(0)));
        expect(crowd[39]!.look().line).toBe(cablePath(...place(39)));
        run(5000);
        const hidden = cable();
        hidden.motion.to(A, B, false);
        expect(hidden.look().line).toBe(cablePath(A, B));
        run(100);
        hidden.motion.to(A, FAR, false);
        expect(hidden.look().line).toBe(cablePath(A, FAR));
        run(100);
        expect(run(500)).toBe(0);
    });

    it('is moved by what it carries, only seen and not pressed there, and lets go of its outputs', () => {
        const notes = feed();
        const { motion, look } = cable();
        motion.follow([notes.source]);
        motion.to(A, B);
        notes.say({ carries: 'notes', count: 0, held: 0 });
        run(100);
        notes.say({ carries: 'notes', count: 1, held: 1 });
        run(100);
        expect(look().line).toBe(cablePath(A, B));
        expect(look().wire).not.toBe(look().line);
        run(1000);
        expect(look()).toMatchObject({ wire: look().line, signal: 0.5 });
        motion.follow([]);
        expect(notes.listeners.size).toBe(0);
        run(50);
        expect(look().signal).toBe(0);
    });

    it('hangs still with reduced motion, and only its light says what it carries', () => {
        reduced = true;
        const sound = feed();
        const { motion, look, looks } = cable();
        motion.follow([sound.source]);
        motion.to(A, B);
        run(100);
        motion.to(A, FAR);
        sound.say({ carries: 'sound', peak: 0.5, wave: Array.from({ length: 64 }, () => 1) });
        run(1000);
        expect(looks.every((one) => one.wire === cablePath(A, B) || one.wire === cablePath(A, FAR))).toBe(true);
        expect(look().signal).toBeGreaterThan(0.5);
    });

    it('swings into another way when a card comes to stand before it, and does not jump', () => {
        const { motion, looks, look } = cable();
        motion.to(A, B);
        run(100);
        const before = look().line;
        const way = [{ x: 100, y: 90 }, { x: 200, y: 90 }];
        motion.to(A, B, true, way);
        run(16);
        const first = look().line;
        expect(first).not.toBe(cablePath(A, B, cableHang(A, B, way)));
        run(3000);
        expect(look().line).toBe(cablePath(A, B, cableHang(A, B, way)));
        expect(looks.length).toBeGreaterThan(5);
        motion.to(A, B, true);
        run(3000);
        expect(look().line).toBe(before);
        expect(run(500), 'at rest').toBe(0);
    });

    it('is on its way at once where less motion is asked for', () => {
        reduced = true;
        const { motion, look } = cable();
        motion.to(A, B);
        const way = [{ x: 100, y: 90 }, { x: 200, y: 90 }];
        motion.to(A, B, true, way);
        run(32);
        expect(look().line).toBe(cablePath(A, B, cableHang(A, B, way)));
    });
});
