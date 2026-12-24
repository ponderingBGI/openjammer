/**
 * How loud a sound is to the ear, in LUFS, as ITU-R BS.1770 measures it: the
 * number streaming services and mixers go by. Silences count for nothing, so a
 * clap once a bar is as loud as the clap.
 */

/** Two zeros and two poles: `b0 b1 b2 a1 a2`. */
type Filter = readonly [number, number, number, number, number];

/** What is high is lifted, as a head lifts it, and what is very low is taken away, at a sample rate. */
function ear(rate: number): [Filter, Filter] {
    const shape = (hz: number, q: number) => {
        const w = Math.tan((Math.PI * hz) / rate);
        return { w: w * w, wide: w / q, all: 1 + w / q + w * w };
    };
    const head = shape(1681.974450955533, 0.7071752369554196);
    const [high, middle] = [1.584864701130855, 1.258720930232562];
    const low = shape(38.13547087602444, 0.5003270373238773);
    const poles = ({ w, wide, all }: typeof low) => [(2 * (w - 1)) / all, (1 - wide + w) / all] as const;
    return [
        [(high + middle * head.wide + head.w) / head.all, (2 * (head.w - high)) / head.all, (high - middle * head.wide + head.w) / head.all, ...poles(head)],
        [1, -2, 1, ...poles(low)],
    ];
}

const lufsOf = (power: number) => 10 * Math.log10(power) - 0.691;
/** Under this a stretch is silence, in LUFS. */
const SILENT = -70;
/** What is so much softer than the rest does not count, in decibels. */
const SOFTER = 10;

export class Loudness {
    /** The loudest sample, where 1 is full scale. */
    peak = 0;
    readonly channels: number;
    readonly #filters: [Filter, Filter];
    /** What both filters remember, four numbers for each channel. */
    readonly #past: Float64Array;
    /** The power of each whole tenth of a second. */
    readonly #tenths: number[] = [];
    readonly #rate: number;
    readonly #tenth: number;
    #sum = 0;
    #frames = 0;

    constructor(rate: number, channels: number) {
        this.channels = channels;
        this.#rate = rate;
        this.#filters = ear(rate);
        this.#past = new Float64Array(channels * 4);
        this.#tenth = Math.round(rate / 10);
    }

    /** Hear more of it: for each frame one sample per channel. */
    push(samples: Float32Array): void {
        const { channels } = this;
        const [[a0, a1, a2, a3, a4], [b0, b1, b2, b3, b4]] = this.#filters;
        const past = this.#past;
        for (let at = 0; at + channels <= samples.length; at += channels) {
            for (let c = 0; c < channels; c += 1) {
                const x = samples[at + c]!;
                this.peak = Math.max(this.peak, Math.abs(x));
                const k = c * 4;
                const y = a0 * x + past[k]!;
                past[k] = a1 * x - a3 * y + past[k + 1]!;
                past[k + 1] = a2 * x - a4 * y;
                const z = b0 * y + past[k + 2]!;
                past[k + 2] = b1 * y - b3 * z + past[k + 3]!;
                past[k + 3] = b2 * y - b4 * z;
                this.#sum += z * z;
            }
            this.#frames += 1;
            if (this.#frames < this.#tenth) continue;
            this.#tenths.push(this.#sum / this.#frames);
            [this.#sum, this.#frames] = [0, 0];
        }
    }

    /** How much of it was heard. */
    get seconds(): number {
        return (this.#tenths.length * this.#tenth + this.#frames) / this.#rate;
    }

    /** How loud it was all in all, or `null` when it was silent or shorter than the 0.4 seconds that are measured at a time. */
    get lufs(): number | null {
        const mean = (powers: readonly number[]) => powers.reduce((sum, power) => sum + power, 0) / powers.length;
        const heard = this.#tenths.slice(3).map((_, at) => mean(this.#tenths.slice(at, at + 4))).filter((power) => lufsOf(power) > SILENT);
        if (!heard.length) return null;
        const enough = lufsOf(mean(heard)) - SOFTER;
        return lufsOf(mean(heard.filter((power) => lufsOf(power) > enough)));
    }
}
