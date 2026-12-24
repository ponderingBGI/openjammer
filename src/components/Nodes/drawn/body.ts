/**
 * An instrument as the thing it is: strings to pluck, keys that go down, bars
 * to strike, a tube that is blown. What sounds in it are its tones, and all that
 * moves is how each of them is now, so one drawing serves the card, on which a
 * hand plays it (`PlayedBody.tsx`), and the small picture on the shelf
 * (`toys.ts`). The instruments are in `bodies.ts`.
 */

import { stepSpring } from '../../../motion/spring';
import { clamp } from './drawing';
import type { Shape } from './shapes';

/** One thing of an instrument that sounds, as it is now. */
export interface Tone {
    /** How far it is out of its place, -1 to 1, and how far it swings to both sides. */
    swing: number;
    wide: number;
    lit: number;
    /** How far it is pressed down, 0 to 1. */
    down: number;
    /** Where on it a finger is (a fret, a hole), and how much of that finger there is. */
    stop: number;
    finger: number;
}

export interface Touch {
    tone: number;
    key: number;
    stop: number;
    /** How hard a hand strikes there. */
    velocity: number;
}

/** The fingers of the hand that does not strike: where each tone is held, or `null` where it is not. */
export type Grip = readonly (number | null)[];

export interface Body {
    tones: number;
    /** It goes on ringing when the hand has left it: a string, a bar. */
    rings: boolean;
    /** How often a tone swings in a second, as it is seen. */
    swings: number;
    /** The seconds in which it dies away, held or not: endless for what is bowed or blown. */
    dies: number;
    /** What a hand at a place sounds, with the fingers where they are. */
    under: (x: number, y: number, grip: Grip) => Touch | null;
    /** Where the fingers go for a hand at a place: nowhere new with nothing. */
    grip?: (x: number, y: number) => Grip | null;
    /** The fingers stay where they were put down while the hand goes over the strings. */
    strums?: boolean;
    /** What the fingers hold, by its name. */
    names?: (grip: Grip) => string;
    /** Which tone sounds a key, and where on it, of those that are free. */
    place: (key: number, free: (tone: number) => boolean) => { tone: number; stop: number };
    /** Where on a tone a key lies, or `null` where no hand would hold it: what a chord needs is made free, each finger one string further down. */
    reach?: (key: number, tone: number) => number | null;
    /** As many shapes whatever the tones do. `stroke` goes to and fro, -1 to 1, while a note is held: a bow. */
    shapes: (tones: readonly Tone[], stroke: number) => Shape[];
    /** A few keys that show what it is, one after the other. */
    tune: readonly number[];
}

/** A key brought into a range by whole octaves. */
export function folded(key: number, low: number, high: number): number {
    if (key < low) return key + 12 * Math.ceil((low - key) / 12);
    return key > high ? key - 12 * Math.ceil((key - high) / 12) : key;
}

/** The keys without a sharp, and how many of them lie below one: from C, seven to an octave. */
const WHITE = [0, 2, 4, 5, 7, 9, 11];
export const isWhite = (key: number) => WHITE.includes(((key % 12) + 12) % 12);
/** The white key `steps` above a white key. */
export function whiteUp(from: number, steps: number): number {
    const at = WHITE.indexOf(((from % 12) + 12) % 12) + steps;
    return from - (((from % 12) + 12) % 12) + 12 * Math.floor(at / 7) + WHITE[((at % 7) + 7) % 7]!;
}
/** How many white keys a key lies above a white one: a black key counts as the one below it. */
export const whitesFrom = (from: number, key: number) => {
    let steps = 0;
    while (whiteUp(from, steps + 1) <= key) steps++;
    return steps;
};

/** A key goes down and up as fast as a finger. */
const PRESS = { response: 0.09, damping: 0.8 };
/** Seconds until a finger is where it goes, and until it is there or gone. */
const FINGER = 0.05;
/** Seconds a tone that is let go is still seen, where it does not ring on. */
const LET_GO = 0.12;
/** Seconds a bar is down under what strikes it. */
const STRUCK = 0.06;
/** Seconds a bow takes one way. */
const BOW = 0.85;

/** The tones as they move: struck, held, let go. */
export class BodyMotion {
    readonly tones: Tone[];
    stroke = 0;
    private readonly speed: number[];
    private readonly phase: number[];
    private readonly goal: number[];
    /** The key that sounds on each tone, while it is held. */
    private readonly held: (number | null)[];
    /** How long it is since each was struck. */
    private readonly since: number[];
    private way = 1;
    private hover: Grip = [];
    private readonly body: Body;

    constructor(body: Body) {
        this.body = body;
        this.tones = Array.from({ length: body.tones }, () => ({ swing: 0, wide: 0, lit: 0, down: 0, stop: 0, finger: 0 }));
        [this.speed, this.phase, this.goal] = [this.tones.map(() => 0), this.tones.map(() => 0), this.tones.map(() => 0)];
        this.held = this.tones.map(() => null);
        this.since = this.tones.map(() => Infinity);
    }

    /** A note begins: where a hand put it, or where a player would. */
    on(key: number, velocity: number, at?: { tone: number; stop: number }): void {
        const { tone, stop } = at ?? this.placed(key);
        const now = this.tones[tone];
        if (!now) return;
        // A finger that comes to a string that lay still is there at once: only one that was on it slides.
        if (now.finger < 0.05) now.stop = stop;
        this.goal[tone] = stop;
        this.held[tone] = key;
        this.since[tone] = 0;
        this.phase[tone] = 0;
        now.wide = Math.max(now.wide, 0.35 + 0.65 * velocity);
        now.lit = 0.4 + 0.6 * velocity;
        this.way = -this.way;
    }

    /** Those struck with it are taken: the notes of a chord lie on strings of their own. */
    private readonly free = (tone: number) => this.held[tone] === null && this.since[tone]! > 0.03;

    private placed(key: number): { tone: number; stop: number } {
        const best = this.body.place(key, this.free);
        const { reach } = this.body;
        if (!reach || (this.free(best.tone) && reach(key, best.tone) !== null)) return best;
        for (let tone = this.tones.length - 1; tone > 0; tone--) {
            const stop = reach(key, tone);
            if (stop !== null && this.givesWay(tone)) return { tone, stop };
        }
        return best;
    }

    /** Make a string free: what sounds on it goes to the one below, and what sounds there further on. */
    private givesWay(tone: number): boolean {
        if (this.free(tone)) return true;
        const key = this.held[tone];
        const stop = key === null || key === undefined || tone === 0 ? null : this.body.reach?.(key, tone - 1) ?? null;
        if (stop === null || !this.givesWay(tone - 1)) return false;
        this.tones[tone - 1] = { ...this.tones[tone]!, stop };
        this.goal[tone - 1] = stop;
        for (const of of [this.speed, this.phase, this.held, this.since]) of[tone - 1] = of[tone]!;
        this.held[tone] = null;
        this.since[tone] = Infinity;
        return true;
    }

    off(key: number): void {
        this.held.forEach((one, tone) => { if (one === key) this.held[tone] = null; });
    }

    /** Only these keys still sound. */
    only(keys: readonly number[]): void {
        this.held.forEach((one, tone) => { if (one !== null && !keys.includes(one)) this.held[tone] = null; });
    }

    /** The fingers where a hand shows them, before anything sounds. */
    shows(grip: Grip): void {
        this.hover = grip;
        grip.forEach((stop, tone) => {
            if (stop === null) return;
            if (this.tones[tone]!.finger < 0.05) this.tones[tone]!.stop = stop;
            this.goal[tone] = stop;
        });
    }

    /** Go on by `seconds`. Whether anything still moves. */
    step(seconds: number): boolean {
        const { rings, swings, dies } = this.body;
        const endless = dies === Infinity;
        const near = 1 - Math.exp(-seconds / FINGER);
        let moving = false;
        let sounds = false;
        this.tones.forEach((now, i) => {
            const held = this.held[i] !== null;
            this.since[i]! += seconds;
            const less = Math.exp(-seconds / (rings || held ? dies : LET_GO));
            now.wide = held && endless ? now.wide + (0.7 - now.wide) * (1 - Math.exp(-seconds / 0.2)) : now.wide * less;
            now.lit *= less;
            this.phase[i]! += seconds;
            now.swing = now.wide * Math.sin(2 * Math.PI * swings * this.phase[i]!);
            // A key stays down under the finger; a bar gives way for a moment.
            const press = held && (!rings || this.since[i]! < STRUCK) ? 1 : 0;
            const [away, speed] = stepSpring(now.down - press, this.speed[i]!, seconds, PRESS.response, PRESS.damping);
            now.down = away + press;
            this.speed[i] = speed;
            const finger = held || typeof this.hover[i] === 'number' || (rings && now.lit > 0.2) ? 1 : 0;
            now.finger += (finger - now.finger) * near;
            now.stop += (this.goal[i]! - now.stop) * near;
            sounds ||= held;
            if (now.wide < 0.01 && now.lit < 0.01 && Math.abs(away) < 0.004 && Math.abs(speed) < 0.04 && Math.abs(finger - now.finger) < 0.01 && Math.abs(this.goal[i]! - now.stop) < 0.01) {
                now.wide = now.swing = now.lit = this.speed[i] = 0;
                [now.down, now.finger, now.stop] = [press, finger, this.goal[i]!];
            } else moving = true;
            moving ||= held && rings && this.since[i]! < STRUCK;
        });
        if (sounds && endless) {
            this.stroke += (this.way * 2 * seconds) / BOW;
            if (Math.abs(this.stroke) > 1) this.way = -Math.sign(this.stroke);
            this.stroke = clamp(this.stroke, -1, 1);
            moving = true;
        }
        return moving;
    }
}

/** The tones of a body that plays its tune by itself, `time` seconds after it began, and how much of that there is. */
export function tuneOf({ tones, tune, place, rings, swings }: Body, time: number, alive: number): { tones: Tone[]; stroke: number } {
    const [beat, bar] = [0.19, 0.19 * tune.length];
    const now: Tone[] = Array.from({ length: tones }, () => ({ swing: 0, wide: 0, lit: 0, down: 0, stop: 0, finger: 0 }));
    const taken = new Set<number>();
    tune.forEach((key, i) => {
        const { tone, stop } = place(key, (one) => !taken.has(one));
        taken.add(tone);
        const since = (((time - i * beat) % bar) + bar) % bar;
        const lit = time < i * beat ? 0 : rings ? Math.exp(-since / 0.4) : since < beat ? 1 : Math.exp(-(since - beat) / 0.08);
        const one = now[tone]!;
        if (alive * lit <= one.lit) return;
        const wide = alive * lit;
        now[tone] = { wide, lit: wide, swing: wide * Math.sin(2 * Math.PI * swings * since), down: since < beat ? alive : 0, stop, finger: Math.min(1, 2 * wide) };
    });
    return { tones: now, stroke: alive * Math.sin(time * 4) };
}
