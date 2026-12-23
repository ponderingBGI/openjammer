/**
 * The Sampler's face on the core: what the old Sampler card and its key map
 * (Sampler Visual) said, read from an `audio.sampler` node.
 *
 * The kind plays up to eight samples (`zone1`..`zone8`), each from its root
 * note (`root1`..`root8`, -1 for the root the file says), and a note plays the
 * zone whose root is nearest to it (`kinds/audio.sampler/README.md`). So the
 * old card's one sample is zone 1 and its ROOT is `root1`; the old key map,
 * which answered "which key does what", is the keyboard coloured by the zone
 * each key plays, worked out here as the kind works it out.
 *
 * Pure functions only, so the face, its tests and the projection share them.
 */

/** How many samples an `audio.sampler` holds. */
const SAMPLER_ZONES = 8;

/** The bytes input of zone `n` (from 1). */
export const zonePort = (n: number) => `zone${n}`;

/** The root input of zone `n` (from 1). */
export const rootPort = (n: number) => `root${n}`;

/** Zone numbers, 1 to 8. */
const ZONE_NUMBERS: readonly number[] = Array.from({ length: SAMPLER_ZONES }, (_, i) => i + 1);

/** The keys of a sampler's pads: the white ones from middle C, which the top row of letters plays. */
export const PAD_ROOTS: readonly number[] = [60, 62, 64, 65, 67, 69, 71, 72];

/**
 * The zones that are pads to hit, in the order they lie: each on a pad's key,
 * and the pedal down, so that a hit is heard to its end. Samples spread over
 * the keyboard are one instrument, and no pads.
 */
export function padsOf(zones: readonly Zone[], pedal: unknown): Zone[] {
    const loaded = zones.filter((zone) => zone.constant).sort((a, b) => a.root - b.root || a.n - b.n);
    return typeof pedal === 'number' && pedal >= 0.5 && loaded.every((zone) => PAD_ROOTS.includes(zone.root)) ? loaded : [];
}

/** The key of the next pad: the first that no pad has. */
export const freePad = (pads: readonly Zone[]): number | undefined => PAD_ROOTS.find((key) => !pads.some(({ root }) => root === key));

/** The root a zone plays from when neither its input nor its file says one: middle C. */
const DEFAULT_ROOT = 60;

/**
 * The root note a WAV's `smpl` chunk names, with its cents as a fraction, or
 * `null` when it has none (or names no MIDI key). Read as the kind reads it.
 */
export function wavRoot(bytes: Uint8Array): number | null {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
    if (bytes.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
    let at = 12;
    while (at + 8 <= bytes.length) {
        const size = view.getUint32(at + 4, true);
        const body = at + 8;
        if (tag(at) === 'smpl' && size >= 36 && body + 20 <= bytes.length) {
            const unity = view.getUint32(body + 12, true);
            if (unity >= 128) return null;
            return unity + view.getUint32(body + 16, true) / 4_294_967_296;
        }
        at = body + size + (size & 1);
    }
    return null;
}

/** One zone as the face shows it. */
export interface Zone {
    n: number;
    /** The `blob:` constant it names, or `''` when it holds no sample. */
    constant: string;
    /** The root its input holds: -1 means the file's, else middle C. */
    set: number;
    /** The root it plays from: the input's, else the file's, else middle C. */
    root: number;
}

/**
 * The zones of a node from its `data` (the generic projection's: each input
 * by its name), with the roots the files say where they are known.
 */
export function zonesOf(data: Readonly<Record<string, unknown>>, fileRoots: ReadonlyMap<string, number | null> = new Map()): Zone[] {
    return ZONE_NUMBERS.map((n) => {
        const constant = typeof data[zonePort(n)] === 'string' ? (data[zonePort(n)] as string) : '';
        const raw = data[rootPort(n)];
        const set = typeof raw === 'number' && Number.isFinite(raw) ? raw : -1;
        const hash = /^blob:([0-9a-f]{64})/.exec(constant)?.[1];
        const fromFile = hash ? fileRoots.get(hash) : undefined;
        return { n, constant, set, root: set >= 0 ? set : (fromFile ?? DEFAULT_ROOT) };
    });
}

/**
 * The zone a key plays (its number), or `null` when no zone holds a sample:
 * the one whose root is nearest to the key moved by `transpose`, and of two
 * as near the one with the lower root, as `audio.sampler` chooses.
 */
export function zoneForKey(zones: readonly Zone[], key: number, transpose = 0): number | null {
    const played = key + transpose;
    let best: Zone | null = null;
    for (const zone of zones) {
        if (!zone.constant) continue;
        if (!best) {
            best = zone;
            continue;
        }
        const distance = Math.abs(zone.root - played);
        const was = Math.abs(best.root - played);
        if (distance < was || (distance === was && zone.root < best.root)) best = zone;
    }
    return best ? best.n : null;
}

/**
 * The first zone with no sample and no wire into it (`driven`: the inputs
 * wires drive, by name), or `null` when there is none. A wired zone plays
 * what its wire brings, so a sample set there would not sound.
 */
export function freeZone(zones: readonly Zone[], driven: Readonly<Record<string, string>> = {}): number | null {
    return zones.find((zone) => !zone.constant && !driven[zonePort(zone.n)])?.n ?? null;
}

/**
 * The zones the face lists: every zone that holds a sample or has a root
 * set, and zone 1 always, since it is the card's own sample.
 */
export function listedZones(zones: readonly Zone[]): Zone[] {
    return zones.filter((zone) => zone.n === 1 || zone.constant || zone.set >= 0);
}
