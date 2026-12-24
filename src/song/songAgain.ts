/**
 * Whether what a microphone heard is only the song again, out of the
 * loudspeakers. Then nobody sang it, and it is no part of the song.
 *
 * A room makes the song later, duller and longer, always in the same way. So
 * for each few seconds it finds that way, from what the song played to what
 * came in, and looks at what is left over: of the song next to nothing, of
 * a voice nearly all, also when it sings the very notes that the song plays.
 */

/** It compares at about this many samples a second: a voice is in there, and more would not tell more. */
const RATE = 8000;
/** How long it listens for each look at the room, and how often it looks, in samples of its own. */
const WINDOW = 2048;
const STEP = WINDOW / 4;
/** What it finds the room from, in seconds. In a longer one two clocks drift apart, of a shorter one it is not sure. */
export const STRETCH = 3;
const LEAST = 2;
/** The song is in the microphone up to this much later, in seconds: a wireless loudspeaker takes its time. */
const LATEST = 0.6;
/** So much of the song before a stretch counts for it, in seconds. */
const BEFORE = LATEST + (2 * WINDOW) / RATE;
/** Of the song again less than this is left over, of a second with a voice in it more. */
const LEFT = 0.2;
/** Louder than the room by this much power it is a sound, and one that is this much less than the loudest is none. */
const OVER_ROOM = 4;
const UNDER_LOUDEST = 300;
/** Where voices are, in Hz. */
const LOW = 150;
const HIGH = 3000;

/** What was heard last, at the rate it is compared at; its frames are counted on one clock with all others. */
export class Slowly {
    /** How many samples each of its own stands for, and how many of its own come in a second. */
    readonly by: number;
    readonly rate: number;
    private readonly kept: Float32Array;
    private from = 0;
    private next = 0;
    private sum = 0;
    private last = 0;

    constructor(rate: number, seconds = 12) {
        this.by = Math.max(1, Math.round(rate / RATE));
        this.rate = rate / this.by;
        this.kept = new Float32Array(Math.ceil(seconds * this.rate));
    }

    /** What came from the frame `at` on, all sides together. */
    hear(at: number, samples: Float32Array, channels: number): void {
        const { by, kept } = this;
        const frames = samples.length / channels;
        if (at !== this.next) {
            this.from = Math.ceil(at / by);
            this.sum = this.last = 0;
        }
        this.next = at + frames;
        for (let frame = 0; frame < frames; frame++) {
            for (let side = 0; side < channels; side++) this.sum += samples[frame * channels + side]!;
            if ((at + frame + 1) % by) continue;
            const mean = this.sum / by / channels;
            // Two means one after the other, or what is above its rate would come back lower.
            kept[Math.floor((at + frame) / by) % kept.length] = (mean + this.last) / 2;
            this.last = mean;
            this.sum = 0;
        }
    }

    /** The first and the end of what is there, in its own samples. */
    get span(): [number, number] {
        const end = Math.floor(this.next / this.by);
        return [Math.max(this.from, end - this.kept.length), end];
    }

    /** From `from` to `to`, quiet where nothing was heard. */
    part(from: number, to: number): Float32Array {
        const [first, end] = this.span;
        return Float32Array.from({ length: to - from }, (_, i) => (from + i >= first && from + i < end ? this.kept[(from + i) % this.kept.length]! : 0));
    }
}

const circles = new Map<number, Float64Array>();
/** The cosines of a whole turn in `n` steps, and a quarter more, where the sines begin. */
function circle(n: number): Float64Array {
    const known = circles.get(n) ?? Float64Array.from({ length: n + n / 4 }, (_, i) => Math.cos((2 * Math.PI * i) / n));
    circles.set(n, known);
    return known;
}

/** The spectrum of `re` and `im` in their place, a power of two long. */
function turn(re: Float64Array, im: Float64Array): void {
    const n = re.length;
    const round = circle(n);
    for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) {
            [re[i], re[j]] = [re[j]!, re[i]!];
            [im[i], im[j]] = [im[j]!, im[i]!];
        }
    }
    for (let size = 2; size <= n; size *= 2) {
        const half = size / 2;
        for (let k = 0; k < half; k++) {
            const cos = round[(k * n) / size]!;
            const sin = round[(k * n) / size + n / 4]!;
            for (let i = k; i < n; i += size) {
                const x = re[i + half]! * cos - im[i + half]! * sin;
                const y = re[i + half]! * sin + im[i + half]! * cos;
                re[i + half] = re[i]! - x;
                im[i + half] = im[i]! - y;
                re[i]! += x;
                im[i]! += y;
            }
        }
    }
}

/** How much later `song` is in `heard`, in samples: where the two fall on each other best, their colours aside. */
function delayOf(heard: Float32Array, song: Float32Array, most: number, rate: number): number {
    const n = 2 ** Math.ceil(Math.log2(heard.length + most));
    const [a, b, c, d] = [new Float64Array(n), new Float64Array(n), new Float64Array(n), new Float64Array(n)];
    a.set(heard);
    c.set(song);
    turn(a, b);
    turn(c, d);
    const [low, high] = [Math.ceil((LOW * n) / rate), Math.floor((HIGH * n) / rate)];
    const [x, y] = [new Float64Array(n), new Float64Array(n)];
    let loudest = 0;
    for (let i = low; i <= high; i++) {
        x[i] = a[i]! * c[i]! + b[i]! * d[i]!;
        // Turned the other way round, forth is back.
        y[i] = -(b[i]! * c[i]! - a[i]! * d[i]!);
        loudest = Math.max(loudest, Math.hypot(x[i]!, y[i]!));
    }
    if (!loudest) return 0;
    for (let i = low; i <= high; i++) {
        const flat = (Math.hypot(x[i]!, y[i]!) + loudest / 1000) ** 0.8;
        x[i]! /= flat;
        y[i]! /= flat;
    }
    turn(x, y);
    let best = 0;
    for (let i = 1; i < most; i++) if (Math.abs(x[i]!) > Math.abs(x[best]!)) best = i;
    return best;
}

/** The spectra of `sound`, a window at a time, only where voices are. */
function looks(sound: Float32Array, rate: number): Array<{ re: Float64Array; im: Float64Array }> {
    const [low, high] = [Math.ceil((LOW * WINDOW) / rate), Math.floor((HIGH * WINDOW) / rate)];
    return Array.from({ length: Math.floor((sound.length - WINDOW) / STEP) + 1 }, (_, look) => {
        const re = Float64Array.from({ length: WINDOW }, (_, i) => sound[look * STEP + i]! * (0.5 - 0.5 * circle(WINDOW)[i]!));
        const im = new Float64Array(WINDOW);
        turn(re, im);
        return { re: re.slice(low, high), im: im.slice(low, high) };
    });
}

/**
 * How loud each second of `heard` is, up to its last, and how much of it is not
 * `song`, which begins `before` samples earlier. The first `unheard` samples of
 * the song are not known, nor is what the room made of them. The power is that
 * of a sample.
 */
function leftOver(heard: Float32Array, song: Float32Array, before: number, unheard: number, rate: number): Array<{ until: number; power: number; left: number }> {
    const later = Math.max(0, delayOf(heard, song.subarray(before), before - WINDOW, rate) - 32);
    const early = before - later - 2 * STEP;
    const lost = Math.max(0, Math.ceil((unheard - early) / STEP));
    const known = (sound: Float32Array) => looks(sound, rate).slice(lost);
    const mine = known(heard);
    // The room rings on longer than a window: the one before counts too.
    const now = known(song.subarray(before - later, before - later + heard.length));
    const then = known(song.subarray(early, early + heard.length));
    const rest = mine.map(() => ({ power: 0, left: 0 }));
    const sure = 1 - (2 * WINDOW) / heard.length;
    for (let bin = 0; bin < mine[0]!.re.length; bin++) {
        // The two numbers a and b that bring a·now + b·then nearest to what was heard.
        let [nn, tt, ntRe, ntIm, nRe, nIm, tRe, tIm] = [0, 0, 0, 0, 0, 0, 0, 0];
        for (let look = 0; look < mine.length; look++) {
            const [hr, hi, nr, ni, tr, ti] = [mine[look]!.re[bin]!, mine[look]!.im[bin]!, now[look]!.re[bin]!, now[look]!.im[bin]!, then[look]!.re[bin]!, then[look]!.im[bin]!];
            nn += nr * nr + ni * ni;
            tt += tr * tr + ti * ti;
            ntRe += nr * tr + ni * ti;
            ntIm += nr * ti - ni * tr;
            nRe += nr * hr + ni * hi;
            nIm += nr * hi - ni * hr;
            tRe += tr * hr + ti * hi;
            tIm += tr * hi - ti * hr;
        }
        const least = 1e-3 * (nn + tt) + 1e-12;
        nn += least;
        tt += least;
        const all = nn * tt - ntRe * ntRe - ntIm * ntIm;
        const [aRe, aIm] = [(tt * nRe - (ntRe * tRe - ntIm * tIm)) / all, (tt * nIm - (ntRe * tIm + ntIm * tRe)) / all];
        const [bRe, bIm] = [(nn * tRe - (ntRe * nRe + ntIm * nIm)) / all, (nn * tIm - (ntRe * nIm - ntIm * nRe)) / all];
        for (let look = 0; look < mine.length; look++) {
            const [hr, hi, nr, ni, tr, ti] = [mine[look]!.re[bin]!, mine[look]!.im[bin]!, now[look]!.re[bin]!, now[look]!.im[bin]!, then[look]!.re[bin]!, then[look]!.im[bin]!];
            rest[look]!.power += hr * hr + hi * hi;
            rest[look]!.left += (hr - aRe * nr + aIm * ni - bRe * tr + bIm * ti) ** 2 + (hi - aRe * ni - aIm * nr - bRe * ti - bIm * tr) ** 2;
        }
    }
    const second = Math.floor(rate / STEP);
    const count = Math.floor(rest.length / second);
    const first = rest.length - count * second;
    // Both halves of the spectrum, and what the window takes away.
    const scale = 2 / (0.375 * WINDOW * WINDOW * second);
    return Array.from({ length: count }, (_, i) => {
        const at = first + i * second;
        const part = rest.slice(at, at + second);
        const sum = (of: 'power' | 'left') => part.reduce((all, look) => all + look[of], 0) * scale;
        return { until: (lost + at + second - 1) * STEP + WINDOW, power: sum('power'), left: sum('left') / sure };
    });
}

/** A sound the speaker plays. In one of a track that is `mine`, there is also what the microphone hears now. */
export interface Beside {
    sound: Slowly;
    mine: boolean;
}

/** Says of one phrase that a microphone `heard`, from the frame `at` on, whether it is only the song again. */
export class SongAgain {
    private readonly heard: Slowly;
    private readonly from: number;
    private to: number;
    private loudest = 0;
    private looked = false;
    /** Something in it was not the song, or it can't be told. */
    private sung = false;

    constructor(heard: Slowly, at: number) {
        this.heard = heard;
        this.from = this.to = Math.ceil(at / heard.by);
    }

    /** Look at what came since, with the `songs` there were and the power of the quiet room; at all that is left when it is over at the frame `end`. */
    look(songs: readonly Beside[] | null, room: number, end = Infinity): void {
        const { heard } = this;
        if (!songs) this.sung = true;
        if (!songs || this.sung) return;
        const size = Math.floor(STRETCH * heard.rate);
        // What came before the song was listened to can't be told.
        const known = Math.max(...songs.map(({ sound }) => sound.span[0]));
        this.to = Math.max(this.to, known);
        const until = Math.min(Math.floor(end / heard.by), heard.span[1], ...songs.map(({ sound }) => sound.span[1]));
        for (; !this.sung && this.to + size <= until; this.to += size) this.stretch(songs, this.to, this.to + size, room);
        if (end === Infinity || this.sung || until <= this.to) return;
        // A short phrase is looked at with what was heard before it.
        const from = Math.max(known, heard.span[0], until - size);
        if (until - from >= LEAST * heard.rate) this.stretch(songs, from, until, room);
        else this.sung = true;
        this.to = until;
    }

    /** Whether all that it looked at is only the song again. */
    get only(): boolean {
        return this.looked && !this.sung;
    }

    private stretch(songs: readonly Beside[], from: number, to: number, room: number): void {
        const { heard } = this;
        const before = Math.floor(BEFORE * heard.rate);
        this.looked = true;
        if (heard.span[0] > from) {
            this.sung = true;
            return;
        }
        const mic = heard.part(from - before, to);
        const power = dot(mic, mic) + 1e-12;
        const song = new Float32Array(mic.length);
        for (const { sound, mine } of songs) {
            const part = sound.part(from - before, to);
            // What the microphone hears now is in there at the same moment. What comes back from the room is later.
            const own = mine ? dot(part, mic) / power : 0;
            for (let i = 0; i < song.length; i++) song[i]! += part[i]! - own * mic[i]!;
        }
        const unheard = Math.max(...songs.map(({ sound }) => sound.span[0])) - (from - before);
        const seconds = leftOver(mic.subarray(before), song, before, unheard, heard.rate).filter(({ until }) => from + until > this.from);
        this.loudest = Math.max(this.loudest, ...seconds.map((second) => second.power));
        this.sung = seconds.some(({ power: all, left }) => left > LEFT * all && left > OVER_ROOM * room && all > this.loudest / UNDER_LOUDEST);
    }
}

function dot(a: Float32Array, b: Float32Array): number {
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
    return sum;
}
