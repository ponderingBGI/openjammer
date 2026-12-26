/**
 * An ear at a microphone: it tells what is sung or played from the quiet of
 * the room, and keeps each phrase of it whole, from just before its first
 * sound. So nobody has to press Record first.
 *
 * It hears samples in order, each at its frame of the engine's audio clock,
 * and knows nothing of the song.
 */

/** How long it listens for each look at how loud it is, in seconds. */
const HOP = 0.01;
/** A phrase has begun once this many of the last {@link LOOKS} looks were loud: a knock on the table is none. */
const LOUD = 8;
const LOOKS = 30;
/** Louder than the room by this many dB is a sound, and one goes on until it is as near to the room as the second. */
const OPENS = 12;
const HOLDS = 6;
/** Below this it is quiet, however quiet the room is, in dB of full scale. */
const FAINT = -54;
/** How fast the room is taken to get louder, in dB a second: slowly under a sound, so that a long one is not taken for the room. */
const RISES = 3;
const RISES_UNDER = 0.1;
/** Quiet for this long, and what comes next is another phrase. */
const GAP = 3;
/** What is kept before the first sound and after the last, in seconds: an edge that is pulled out finds it. */
const LEAD = 1;
const TAIL = 0.4;
/** What was heard last, kept so that a phrase can begin before it is noticed, in seconds. */
const MEMORY = 3;
/** The most samples of one phrase: ten minutes of one voice. */
export const MOST_SAMPLES = 28_800_000;
/** The frames each pair of a wave's picture stands for. */
const PEAK = 256;

/** A phrase as it was heard, from its lead on. */
export class Take {
    readonly rate: number;
    readonly channels: number;
    /** The frame its first sample is of, and how many frames come before the first sound. */
    readonly at: number;
    lead: number;
    frames = 0;
    /** It has ended: nothing more comes to it. */
    over = false;
    /** End it here. */
    stop: () => void = () => {};
    /** End it here, and say whether it is only the song again, out of the loudspeakers. */
    onlySong?: () => Promise<boolean>;
    private pieces: Float32Array[] = [];
    private readonly peaks: number[] = [];

    constructor(rate: number, channels: number, at: number, lead: number) {
        this.rate = rate;
        this.channels = channels;
        this.at = at;
        this.lead = lead;
    }

    /** From its first sound on, in seconds. */
    get seconds(): number {
        return Math.max(0, this.frames - this.lead) / this.rate;
    }

    add(samples: Float32Array): void {
        if (!samples.length) return;
        this.pieces.push(samples);
        const { peaks, channels } = this;
        for (let i = 0; i < samples.length; i++) {
            const pair = Math.floor((this.frames + Math.floor(i / channels)) / PEAK) * 2;
            const x = samples[i]!;
            if (pair >= peaks.length) peaks.push(x, x);
            else if (x < peaks[pair]!) peaks[pair] = x;
            else if (x > peaks[pair + 1]!) peaks[pair + 1] = x;
        }
        this.frames += samples.length / channels;
    }

    /** Nothing of it from the frame `at` on. */
    endAt(at: number): void {
        const frames = Math.min(this.frames, Math.max(0, at - this.at));
        let left = frames * this.channels;
        this.pieces = this.pieces.flatMap((piece) => {
            const some = piece.subarray(0, Math.max(0, left));
            left -= some.length;
            return some.length ? [some] : [];
        });
        this.peaks.length = Math.min(this.peaks.length, Math.ceil(frames / PEAK) * 2);
        this.frames = frames;
    }

    /** Its picture from the frame `from` after its first sound on: the lowest and the highest in each of `columns` of `per` frames. */
    picture(columns: number, per: number, from = 0): Float32Array {
        const out = new Float32Array(columns * 2);
        const at = (column: number) => Math.floor((this.lead + from + column * per) / PEAK);
        for (let column = 0; column < columns; column++) {
            const [first, last] = [at(column), Math.max(at(column) + 1, at(column + 1))];
            let [low, high] = [Infinity, -Infinity];
            for (let pair = first; pair < last && pair * 2 < this.peaks.length; pair++) {
                low = Math.min(low, this.peaks[pair * 2]!);
                high = Math.max(high, this.peaks[pair * 2 + 1]!);
            }
            if (low <= high) out.set([low, high], column * 2);
        }
        return out;
    }

    /** Every sample of it, a list for each side; one side where both are the same. */
    sound(): Float32Array[] {
        const sides = Array.from({ length: this.channels }, () => new Float32Array(this.frames));
        let frame = 0;
        for (const piece of this.pieces) {
            for (let i = 0; i < piece.length; i++) sides[i % this.channels]![frame + Math.floor(i / this.channels)] = piece[i]!;
            frame += piece.length / this.channels;
        }
        const [left, right] = sides;
        return left && right && left.every((x, i) => x === right[i]) ? [left] : sides;
    }

    /** Let go of its samples. */
    forget(): void {
        this.pieces = [];
    }
}

const loudness = (power: number): number => 10 * Math.log10(power + 1e-12);

export class Ear {
    /** The phrase that is sounding. */
    take: Take | null = null;
    /** The frame that comes next. */
    next = -1;
    private readonly rate: number;
    private readonly channels: number;
    private readonly tell: (take: Take) => void;
    private readonly hop: number;
    /** What was heard last, in order. */
    private heard: Array<{ at: number; samples: Float32Array }> = [];
    private looks: Array<{ at: number; loud: number }> = [];
    /** How loud the room is, in dB. */
    private room: number | null = null;
    /** No phrase begins before this frame: the last one ended there. */
    private free = 0;
    /** Until when it was loud. */
    private until = 0;
    /** The song goes on: a pause in what is sung to it is part of it, and does not end it. */
    along = false;
    /** A person records: every sound counts, and quiet too. */
    private all = false;
    private power = 0;
    private counted = 0;
    /** For each side, the last sample and what is left of it above the rumble. */
    private readonly last: number[];
    private readonly above: number[];

    /** `tell` is given each phrase as it begins, and again when it is over. */
    constructor(rate: number, channels: number, tell: (take: Take) => void) {
        this.rate = rate;
        this.channels = channels;
        this.tell = tell;
        this.hop = Math.round(rate * HOP);
        this.last = Array.from({ length: channels }, () => 0);
        this.above = Array.from({ length: channels }, () => 0);
    }

    /** The power of the quiet room, in that of a sample. */
    get quiet(): number {
        return 10 ** ((this.room ?? FAINT) / 10);
    }

    /** What came in from the frame `at` on, its sides beside each other. */
    hear(at: number, samples: Float32Array): void {
        if (at !== this.next && this.next >= 0) this.lost();
        this.next = at + samples.length / this.channels;
        this.heard.push({ at, samples });
        while (this.heard.length > 1 && this.heard[1]!.at < this.next - MEMORY * this.rate) this.heard.shift();
        this.take?.add(samples);
        // A rumble under 40 Hz, and a level that is off zero, are not a sound.
        const keep = 1 - (2 * Math.PI * 40) / this.rate;
        for (let frame = 0; frame < samples.length / this.channels; frame++) {
            let most = 0;
            for (let side = 0; side < this.channels; side++) {
                const x = samples[frame * this.channels + side]!;
                const y = (this.above[side] = x - this.last[side]! + keep * this.above[side]!);
                this.last[side] = x;
                most = Math.max(most, y * y);
            }
            this.power += most;
            if (++this.counted < this.hop) continue;
            const loud = loudness(this.power / this.hop);
            this.power = this.counted = 0;
            this.look(at + frame + 1 - this.hop, loud);
        }
        if (this.take && this.take.frames * this.channels >= MOST_SAMPLES) this.cut(this.next);
    }

    /** From the frame `at` on everything is one take, however quiet, until it rests. */
    record(at: number): void {
        this.all = true;
        if (!this.take) this.begin(Math.min(this.next, Math.max(at, this.free, this.heard[0]?.at ?? at)));
    }

    /** What is recorded ends at the frame `at`, as a take does with Stop. What sounds on is another phrase. */
    rest(at: number): void {
        if (!this.all) return;
        this.all = false;
        this.end(at);
    }

    /** What comes from the frame `at` on is another phrase, which goes on without a gap where it is loud or recorded. */
    cut(at: number): void {
        const { take } = this;
        if (!take) return;
        const sounds = this.all || this.until > at - 0.25 * this.rate;
        this.end(sounds ? at : Math.min(at, this.until + TAIL * this.rate));
        this.free = at;
        if (sounds && at < this.next) this.begin(at);
        else if (sounds) this.looks = this.looks.map((look) => ({ ...look, at: Math.max(look.at, at) }));
    }

    /** The microphone is gone, or some of what it heard. */
    lost(): void {
        this.cut(this.next);
        this.heard = [];
        this.looks = [];
        this.power = this.counted = 0;
    }

    private look(at: number, loud: number): void {
        this.looks.push({ at, loud });
        if (this.looks.length > LOOKS) this.looks.shift();
        if (this.room === null) {
            // It gets used to the room first.
            if (this.looks.length < LOOKS) return;
            this.room = Math.min(-45, ...this.looks.map((one) => one.loud));
        }
        this.room = loud < this.room ? this.room + (loud - this.room) * 0.3 : Math.min(loud, this.room + (this.take ? RISES_UNDER : RISES) * HOP);
        const holds = Math.max(this.room + HOLDS, FAINT - HOLDS);
        if (this.take) {
            if (loud >= holds) this.until = at + this.hop;
            else if (!this.all && !this.along && at + this.hop - this.until >= GAP * this.rate) this.end(this.until + TAIL * this.rate);
            return;
        }
        const opens = Math.max(this.room + OPENS, FAINT);
        const mine = this.looks.filter((one) => one.at >= this.free);
        if (loud < opens || mine.filter((one) => one.loud >= opens).length < LOUD) return;
        let first = mine.findIndex((one) => one.loud >= opens);
        while (first > 0 && mine[first - 1]!.loud >= holds) first--;
        this.until = at + this.hop;
        this.begin(this.onset(mine[first]!.at, 10 ** (holds / 20)));
    }

    /** The first sample from about `at` on that is louder than `level`, a moment before it. */
    private onset(at: number, level: number): number {
        const least = Math.max(this.free, this.heard[0]?.at ?? at);
        const from = Math.max(least, at - this.hop);
        for (const { at: start, samples } of this.heard) {
            for (let i = Math.max(0, from - start) * this.channels; i < samples.length; i++) {
                const frame = start + Math.floor(i / this.channels);
                if (Math.abs(samples[i]!) >= level) return Math.max(least, frame - Math.round(0.002 * this.rate));
                if (frame > at + this.hop) return Math.max(least, at);
            }
        }
        return Math.max(least, at);
    }

    private begin(at: number): void {
        const from = Math.max(this.heard[0]?.at ?? at, at - LEAD * this.rate);
        const take = new Take(this.rate, this.channels, from, at - from);
        for (const { at: start, samples } of this.heard) take.add(samples.subarray(Math.max(0, from - start) * this.channels));
        take.stop = () => { if (this.take === take) this.cut(this.next); };
        this.take = take;
        this.tell(take);
    }

    private end(at: number): void {
        const { take } = this;
        if (!take) return;
        take.endAt(Math.round(at));
        take.over = true;
        this.free = Math.round(at);
        this.take = null;
        this.tell(take);
    }
}
