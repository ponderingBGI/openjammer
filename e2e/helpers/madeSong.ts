/** A song made up here, so a test needs no recording: a WAV file of 16 bits. */

const RATE = 22_050;
/** What plays in each part of it, a share of the song each: how much of the drums, the bass and the chords. */
const PARTS = [[0.55, 0, 0.5], [1, 0.8, 0.6], [1, 1, 1], [0, 0, 0.9], [1, 1, 1], [0.55, 0, 0.5]] as const;
/** The chords of its bars: the key each stands on, and what is over that. */
const CHORDS = { roots: [45, 41, 48, 43], over: [12, 15, 19, 22] };
/** Chords that are in A minor and in no other key. */
export const A_MINOR: typeof CHORDS = { roots: [45, 50, 52, 45], over: [12, 15, 19] };

const hz = (key: number) => 440 * 2 ** ((key - 69) / 12);
/** The same noise every time. */
function noise(seed: number): () => number {
    let at = seed;
    return () => {
        at = (at * 1_103_515_245 + 12_345) % 2_147_483_648;
        return (at / 1_073_741_824) - 1;
    };
}

/** Drums on the beat from the first sample, a bass between them and four chords, with a quiet part in the middle. `lift` moves its keys. */
export function madeSong(bpm: number, seconds: number, lift = 0, harmony = CHORDS): Buffer {
    const beat = 60 / bpm;
    const frames = Math.round(seconds * RATE);
    const [hiss, sound] = [noise(7 + lift), new Float32Array(frames)];
    const bars = Math.ceil(seconds / (4 * beat));
    let [low, last] = [0, 0];
    for (let i = 0; i < frames; i++) {
        const t = i / RATE;
        const bar = Math.floor(t / (4 * beat));
        // The parts change on every fourth bar.
        const [drums, bass, chords] = PARTS[Math.min(PARTS.length - 1, Math.floor((Math.floor(bar / 4) * 4 * PARTS.length) / bars))]!;
        const inBeat = t % beat;
        const inHalf = t % (beat / 2);
        const n = Math.floor(t / beat);
        const root = harmony.roots[bar % 4]! + lift;
        const white = hiss();
        const bright = white - last;
        last = white;
        const kick = Math.sin(2 * Math.PI * (48 * inBeat + 5.5 * (1 - Math.exp(-inBeat * 34)))) * Math.exp(-inBeat * 9);
        const clap = n % 2 ? white * Math.exp(-inBeat * 19) * 0.35 : 0;
        const hat = bright * Math.exp(-Math.abs(inBeat - beat / 2) * (inBeat < beat / 2 ? 900 : 38)) * 0.2;
        const line = Math.sign(Math.sin(2 * Math.PI * hz(root - 12) * t)) * Math.exp(-inHalf * 5) * (inBeat < beat / 2 ? 0.35 : 1);
        low += (line - low) * 0.09;
        const chord = harmony.over.reduce((sum, up) => sum + Math.sin(2 * Math.PI * hz(root + up) * t + up) * (0.6 + 0.4 * Math.sin(2 * Math.PI * hz(root + up) * 2 * t)), 0);
        const breathes = Math.min(1, inBeat / (beat * 0.6));
        sound[i] = drums * (0.62 * kick + clap + hat) + bass * low * 0.5 + chords * chord * 0.055 * (0.35 + 0.65 * breathes);
    }
    const wav = Buffer.alloc(44 + frames * 2);
    wav.write('RIFF', 0);
    wav.writeUInt32LE(36 + frames * 2, 4);
    wav.write('WAVEfmt ', 8);
    [16, 1 | (1 << 16), RATE, RATE * 2, 2 | (16 << 16)].forEach((value, i) => wav.writeUInt32LE(value, 16 + i * 4));
    wav.write('data', 36);
    wav.writeUInt32LE(frames * 2, 40);
    sound.forEach((value, i) => wav.writeInt16LE(Math.round(Math.tanh(value) * 30_000), 44 + 2 * i));
    return wav;
}
