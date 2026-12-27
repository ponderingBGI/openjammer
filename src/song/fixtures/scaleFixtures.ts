import type { Table, Thing } from '../../ai/meaning/words';
import type { CoreLibraryRow } from '../../core/coreLibrary';
import type { CoreModel } from '../../core/projection';
import type { CoreDoc, CoreNode, Kind } from '../../core/protocol';
import type { Folder, FolderSound, Said } from '../../store/folderStore';
import type { Arrangement, ArrangementClip, ArrangementNote, Source } from '../types';
import { seededRandom } from './prng';

const PPQ = 960;
const BAR = PPQ * 4;

export interface ScaledArrangementOptions {
    tracks: number;
    clipsPerTrack?: number;
    notesPerClip?: number;
    automationPointsPerTrack?: number;
    seed?: number;
}

/**
 * Deterministic large-song arrangement generator parameterized across
 * 100 -> 500 -> 1,000+ tracks and 50k–200k+ MIDI notes, matching the shape of
 * `buildHundredTracks` (mixed MIDI/audio clips, sections, automation lanes).
 */
export function buildScaledArrangement({
    tracks: trackCount,
    clipsPerTrack = 16,
    notesPerClip = 16,
    automationPointsPerTrack = 9,
    seed = 0x5ca1e001,
}: ScaledArrangementOptions): Arrangement {
    const random = seededRandom(seed);
    const sources: Record<string, Source> = {};
    const tracks = Array.from({ length: trackCount }, (_, trackIndex) => {
        const ref = `scale-voice-${trackIndex.toString().padStart(4, '0')}`;
        const trackId = `scale-track-${trackIndex.toString().padStart(4, '0')}`;
        const clips: ArrangementClip[] = [];
        for (let clipIndex = 0; clipIndex < clipsPerTrack; clipIndex++) {
            const ordinal = trackIndex * clipsPerTrack + clipIndex;
            const sourceId = `scale-source-${ordinal.toString().padStart(6, '0')}`;
            const startTick = clipIndex * BAR * 2 + (trackIndex % 4) * (PPQ / 4);
            const lengthTick = BAR * 2;
            if (clipIndex % 5 === 4) {
                sources[sourceId] = {
                    id: sourceId,
                    kind: 'audio',
                    name: `Stem ${ordinal}`,
                    assetId: `0x${(0x10000 + ordinal).toString(16)}`,
                    frames: 192_000,
                    sampleRate: 48_000,
                    channels: 2,
                    naturalBpm: 120,
                };
            } else {
                const step = Math.max(60, Math.floor((lengthTick - 120) / Math.max(1, notesPerClip)));
                const notes: ArrangementNote[] = Array.from({ length: notesPerClip }, (_, noteIndex) => ({
                    id: `scale-note-${ordinal}-${noteIndex}`,
                    tick: noteIndex * step,
                    durTick: random.pick([120, 180, 240, 360]),
                    pitch: 36 + ((trackIndex * 3 + noteIndex * 5 + random.int(0, 4)) % 48),
                    vel: random.int(35, 118),
                }));
                sources[sourceId] = { id: sourceId, kind: 'midi', name: `Pattern ${ordinal}`, notes, lengthTick };
            }
            clips.push({
                id: `scale-clip-${ordinal.toString().padStart(6, '0')}`,
                sourceId,
                startTick,
                lengthTick,
                layerIndex: clipIndex % 5 === 4 ? 1 : 0,
                gain: Number((0.72 + random.float() * 0.24).toFixed(4)),
            });
        }
        return {
            id: trackId,
            name: `Track ${trackIndex + 1}`,
            ref,
            clips,
            gainDb: Number((-12 + random.float() * 9).toFixed(3)),
            pan: Number((-0.8 + random.float() * 1.6).toFixed(3)),
            automation: [
                {
                    id: `${trackId}-gain`,
                    ref: `${ref}:output:gain`,
                    param: 0,
                    state: 'Play' as const,
                    interp: 'Linear' as const,
                    points: Array.from({ length: automationPointsPerTrack }, (_, point) => ({
                        tick: point * BAR * 4,
                        value: Number((-9 + random.float() * 6).toFixed(3)),
                    })),
                },
            ],
        };
    });

    const refs = tracks.map((track) => track.ref);
    const totalBars = Math.max(32, clipsPerTrack * 2);
    return {
        name: `Scaled ${trackCount} Tracks · seed ${seed >>> 0}`,
        schemaVersion: 2,
        idCounter: trackCount * 1_000,
        tempoBpm: 120,
        ppq: PPQ,
        timeSignature: [4, 4],
        sampleRate: 48_000,
        blockSize: 256,
        sources,
        locations: [
            { id: 'scale-sec-intro', name: 'Intro', kind: 'section', startTick: 0, endTick: BAR * 8 },
            { id: 'scale-sec-verse', name: 'Verse', kind: 'section', startTick: BAR * 8, endTick: BAR * 16 },
            { id: 'scale-sec-chorus', name: 'Chorus', kind: 'section', startTick: BAR * 16, endTick: BAR * 24 },
            { id: 'scale-sec-outro', name: 'Outro', kind: 'section', startTick: BAR * 24, endTick: BAR * totalBars },
            { id: 'scale-song-range', name: 'Full Set', kind: 'songRange', startTick: 0, endTick: BAR * totalBars },
        ],
        graph: {
            nodes: [
                ...refs.map((ref, index) => ({
                    ref,
                    type: 'instrument' as const,
                    data: { instrumentId: index % 2 ? 'karplus-nylon' : 'karplus-electric' },
                })),
                { ref: 'scale-master', type: 'speaker' as const },
            ],
            connections: refs.map((ref) => ({ from: ref, to: 'scale-master' })),
        },
        tracks,
    };
}

/** Minimal shipped-shape Kind manifests for benchmarking CoreModel projection and agent planning. */
export function buildBenchKinds(): Map<string, Kind> {
    const list: Kind[] = [
        {
            id: 'audio.saw',
            dir: null,
            shipped: true,
            in: [
                { name: 'freq', flow: 'value', type: 'number', default: 220, min: 20, max: 20_000, unit: 'Hz' },
                { name: 'level', flow: 'value', type: 'number', default: 0.25, min: 0, max: 1 },
            ],
            out: [{ name: 'audio', flow: 'stream', type: 'audio' }],
        },
        {
            id: 'audio.lowpass',
            dir: null,
            shipped: true,
            switched: true,
            in: [
                { name: 'audio', flow: 'stream', type: 'audio' },
                { name: 'cutoff', flow: 'value', type: 'number', default: 1200, min: 20, max: 20_000, unit: 'Hz' },
                { name: 'q', flow: 'value', type: 'number', default: 0.7, min: 0.1, max: 18 },
            ],
            out: [{ name: 'audio', flow: 'stream', type: 'audio' }],
        },
        {
            id: 'audio.gain',
            dir: null,
            shipped: true,
            in: [
                { name: 'audio', flow: 'stream', type: 'audio' },
                { name: 'gain', flow: 'value', type: 'number', default: 1, min: 0, max: 2 },
            ],
            out: [{ name: 'audio', flow: 'stream', type: 'audio' }],
        },
        {
            id: 'audio.mix',
            dir: null,
            shipped: true,
            in: [
                { name: 'a', flow: 'stream', type: 'audio' },
                { name: 'b', flow: 'stream', type: 'audio' },
            ],
            out: [{ name: 'audio', flow: 'stream', type: 'audio' }],
        },
        {
            id: 'audio.envelope',
            dir: null,
            shipped: true,
            in: [{ name: 'audio', flow: 'stream', type: 'audio' }],
            out: [{ name: 'level', flow: 'value', type: 'number' }],
        },
        {
            id: 'ctl.lfo',
            dir: null,
            shipped: true,
            in: [
                { name: 'rate', flow: 'value', type: 'number', default: 1, min: 0.05, max: 20, unit: 'Hz' },
                { name: 'depth', flow: 'value', type: 'number', default: 0.5, min: 0, max: 1 },
            ],
            out: [{ name: 'value', flow: 'value', type: 'number' }],
        },
        {
            id: 'audio.out',
            dir: null,
            shipped: true,
            in: [{ name: 'audio', flow: 'stream', type: 'audio' }],
            out: [],
        },
    ];
    return new Map(list.map((kind) => [kind.id, kind]));
}

export interface ScaledCoreModelOptions {
    /** Number of 11-node voice chains (matching `oj bench` / `core-values.spec.ts`). */
    voices: number;
    lfos?: number;
}

/**
 * Deterministic `CoreModel` matching `oj bench` / `e2e/perf/core-values.spec.ts`:
 * each voice has `audio.saw` -> 4x(`audio.lowpass` -> `audio.gain`) -> `audio.mix` -> `audio.envelope`
 * (11 nodes/voice), plus `lfos` LFOs modulating voice gains and one `audio.out` master.
 * Total nodes = `voices * 11 + lfos + 1`.
 */
export function buildScaledCoreModel({ voices, lfos = 10 }: ScaledCoreModelOptions): CoreModel {
    const kinds = buildBenchKinds();
    const nodes = new Map<string, CoreNode>();
    const wires = new Map<string, string>();
    const layoutNodes = new Map<string, CoreNode>();

    const place = (id: string, x: number, y: number) => {
        layoutNodes.set(id, {
            kind: 'layout',
            sets: new Map([
                ['x', String(x)],
                ['y', String(y)],
            ]),
        });
    };

    for (let v = 0; v < voices; v++) {
        const y = v * 160;
        const osc = `o${v}`;
        nodes.set(osc, {
            kind: 'audio.saw',
            sets: new Map([
                ['freq', String(55 + (v % 400))],
                ['level', '0.05'],
            ]),
        });
        place(osc, 0, y);
        let last = osc;
        for (let s = 0; s < 4; s++) {
            const flt = `f${v}_${s}`;
            const gn = `g${v}_${s}`;
            nodes.set(flt, { kind: 'audio.lowpass', sets: new Map([['cutoff', String(400 + 300 * s)]]) });
            nodes.set(gn, { kind: 'audio.gain', sets: new Map([['gain', '0.9']]) });
            place(flt, 220 + s * 420, y);
            place(gn, 430 + s * 420, y);
            wires.set(`${flt}.audio`, `${last}.audio`);
            wires.set(`${gn}.audio`, `${flt}.audio`);
            last = gn;
        }
        const mix = `m${v}`;
        const env = `e${v}`;
        nodes.set(mix, { kind: 'audio.mix', sets: new Map() });
        nodes.set(env, { kind: 'audio.envelope', sets: new Map() });
        place(mix, 1940, y);
        place(env, 2180, y);
        wires.set(`${mix}.a`, `${last}.audio`);
        if (v > 0) wires.set(`${mix}.b`, `m${v - 1}.audio`);
        wires.set(`${env}.audio`, `${mix}.audio`);
    }

    for (let l = 0; l < lfos; l++) {
        const id = `l${l}`;
        nodes.set(id, { kind: 'ctl.lfo', sets: new Map([['rate', String(0.5 + l)]]) });
        place(id, -260, l * 140);
    }
    if (lfos > 0) {
        for (let v = 0; v < voices; v++) {
            wires.set(`g${v}_3.gain`, `l${v % lfos}.value`);
        }
    }

    nodes.set('master', { kind: 'audio.out', sets: new Map() });
    place('master', 2440, Math.floor((voices * 160) / 2));
    if (voices > 0) wires.set('master.audio', `m${voices - 1}.audio`);

    const patch: CoreDoc = { nodes, wires };
    const layout: CoreDoc = { nodes: layoutNodes, wires: new Map() };
    return { kinds, patch, layout };
}

const LIBRARY_GENRES = [
    'Deep House', 'Techno', 'Ambient', 'Drum and Bass', 'Lo-Fi Hip Hop',
    'Synthwave', 'Acoustic Folk', 'Jazz', 'Orchestral', 'Funk',
    'Dub', 'Breakbeat', 'Minimal', 'Cinematic', 'Neo Soul',
] as const;

const LIBRARY_CATEGORIES = [
    'Drums/Kicks', 'Drums/Snares', 'Drums/HiHats', 'Drums/Percussion', 'Drums/Loops',
    'Bass/Sub', 'Bass/Acid', 'Bass/Analog', 'Synths/Pads', 'Synths/Leads',
    'Synths/Arps', 'Synths/Plucks', 'Vocals/Chops', 'Vocals/Hooks', 'Keys/Piano',
    'Keys/Rhodes', 'Guitars/Electric', 'Guitars/Acoustic', 'FX/Risers', 'FX/Textures',
] as const;

const LIBRARY_ADJECTIVES = [
    'Warm', 'Dark', 'Dusty', 'Punchy', 'Lush', 'Analog', 'Crisp', 'Deep', 'Vintage', 'Gritty',
    'Glassy', 'Subtle', 'Wide', 'Dry', 'Wet', 'Muted', 'Bright', 'Heavy', 'Soft', 'Raw',
] as const;

const LIBRARY_NOUNS = [
    'Kick', 'Snare', 'Hat', 'Clap', 'Rim', 'Loop', 'Pad', 'Lead', 'Bass', 'Chord',
    'Stab', 'Arp', 'Piano', 'Rhodes', 'Vocal', 'Texture', 'Riser', 'Break', 'Guitar', 'Bell',
] as const;

const LIBRARY_KEYS = ['C', 'Cm', 'D', 'Dm', 'E', 'Em', 'F', 'Fm', 'G', 'Gm', 'A', 'Am', 'Bb', 'F#m'] as const;
const LIBRARY_EXTENSIONS = ['.wav', '.flac', '.mp3', '.aiff', '.ogg'] as const;
const LIBRARY_ARTISTS = [
    'Kora Tape', 'Nadia Vance', 'Solstice Lab', 'Midnight Press', 'Analog Union',
    'Velvet Drift', 'Cinder Audio', 'Harbor Sound', 'Echo Foundry', 'Lumen Collective',
] as const;

export interface ScaledLibraryOptions {
    count: number;
    folderCount?: number;
    keptCount?: number;
    seed?: number;
}

export interface ScaledLibraryFixture {
    folders: Folder[];
    kept: CoreLibraryRow[];
    said: Record<string, Said>;
    things: Thing[];
}

/**
 * Deterministic large music library generator (10k / 50k / 100k+ items) producing
 * realistic `Folder[]`, project `CoreLibraryRow[]`, user `Said` annotations, and
 * semantic-search `Thing[]` payloads.
 */
export function buildScaledLibrary({
    count,
    folderCount = 8,
    keptCount = Math.min(200, Math.floor(count / 50)),
    seed = 0x11b4a41,
}: ScaledLibraryOptions): ScaledLibraryFixture {
    const random = seededRandom(seed);
    const folders: Folder[] = Array.from({ length: folderCount }, (_, f) => ({
        id: `folder-${f}`,
        name: `Pack ${f + 1} ${LIBRARY_GENRES[f % LIBRARY_GENRES.length]}`,
        place: { app: `/music/pack-${f + 1}` },
        sounds: [],
    }));
    const folderSounds: FolderSound[][] = Array.from({ length: folderCount }, () => []);
    const said: Record<string, Said> = {};
    const things: Thing[] = new Array<Thing>(count);

    for (let i = 0; i < count; i++) {
        const f = i % folderCount;
        const genre = LIBRARY_GENRES[random.int(0, LIBRARY_GENRES.length - 1)]!;
        const category = LIBRARY_CATEGORIES[random.int(0, LIBRARY_CATEGORIES.length - 1)]!;
        const adj = LIBRARY_ADJECTIVES[random.int(0, LIBRARY_ADJECTIVES.length - 1)]!;
        const noun = LIBRARY_NOUNS[random.int(0, LIBRARY_NOUNS.length - 1)]!;
        const bpm = 70 + random.int(0, 110);
        const key = LIBRARY_KEYS[random.int(0, LIBRARY_KEYS.length - 1)]!;
        const ext = LIBRARY_EXTENSIONS[random.int(0, LIBRARY_EXTENSIONS.length - 1)]!;
        const isSong = i % 11 === 0;
        const artist = isSong ? LIBRARY_ARTISTS[random.int(0, LIBRARY_ARTISTS.length - 1)]! : undefined;
        const title = `${adj} ${noun} ${i.toString(36)}`;
        const fileName = isSong ? `${artist} - ${title}${ext}` : `${adj}_${noun}_${bpm}bpm_${key}_${i}${ext}`;
        const path = `${String((i % 12) + 1).padStart(2, '0')} - ${genre}/${category}/${fileName}`;
        const seconds = isSong ? 120 + random.int(0, 240) : Number((0.4 + random.float() * 16).toFixed(2));
        const size = Math.round(seconds * 48_000 * 2 * 2) + 44;

        folderSounds[f]!.push({
            path,
            size,
            modified: 1_700_000_000_000 + i * 1_000,
            seconds,
            bpm,
            key,
            ...(isSong ? { title, artist } : {}),
            read: 2,
        });

        if (i % 25 === 0) {
            said[`folder-${f}/${path}`] = {
                more: [genre.toLowerCase(), adj.toLowerCase()],
            };
        }

        things[i] = {
            id: `folder-${f}/${path}`,
            says: [
                `${adj.toLowerCase()} ${noun.toLowerCase()}`,
                `${genre.toLowerCase()} ${category.toLowerCase().replace('/', ' ')}`,
            ],
        };
    }

    for (let f = 0; f < folderCount; f++) {
        folders[f] = { ...folders[f]!, sounds: folderSounds[f]! };
    }

    const kept: CoreLibraryRow[] = Array.from({ length: keptCount }, (_, i) => {
        const hash = (i + 1).toString(16).padStart(64, '0');
        const adj = LIBRARY_ADJECTIVES[i % LIBRARY_ADJECTIVES.length]!;
        const noun = LIBRARY_NOUNS[(i * 3) % LIBRARY_NOUNS.length]!;
        const fileName = `${adj} ${noun} Kept ${i}.wav`;
        return {
            blob: { hash, name: fileName, size: 192_044, where: 'here', readers: [] },
            item: {
                id: `core:${hash}`,
                libraryId: 'core-blobs',
                fileName,
                relativePath: fileName,
                duration: 2.0,
                sampleRate: 48_000,
                channels: 2,
                fileSize: 192_044,
                format: 'wav',
                hasWaveform: false,
                tags: [adj.toLowerCase(), noun.toLowerCase()],
                favorite: false,
                addedAt: 1_700_000_000_000 + i * 1_000,
                lastModified: 1_700_000_000_000 + i * 1_000,
                status: 'available',
            },
        };
    });

    return { folders, kept, said, things };
}

export interface SyntheticMeaningTableOptions {
    dims?: number;
    seed?: number;
}

const MEANING_VOCAB = [
    ...new Set([
        ...LIBRARY_GENRES.flatMap((g) => g.toLowerCase().split(/\s+/)),
        ...LIBRARY_CATEGORIES.flatMap((c) => c.toLowerCase().split(/[/\s]+/)),
        ...LIBRARY_ADJECTIVES.map((a) => a.toLowerCase()),
        ...LIBRARY_NOUNS.map((n) => n.toLowerCase()),
        'cave', 'reverb', 'echo', 'delay', 'punchy', 'kick', 'drum', 'drums', 'warm', 'pad',
        'dark', 'bass', 'acid', 'lush', 'ambient', 'synth', 'lead', 'house', 'techno', 'jazz',
        'piano', 'guitar', 'vocal', 'chop', 'break', 'riser', 'sub', 'analog', 'vintage', 'tape',
        'shimmer', 'space', 'deep', 'soft', 'hard', 'bright', 'dull', 'clean', 'dirty', 'distorted',
        'brass', 'trumpet', 'strings', 'cello', 'violin', 'flute', 'organ', 'electric', 'acoustic',
        'groove', 'swing', 'funk', 'soul', 'lo', 'fi', 'hip', 'hop', 'beat', 'melody', 'harmony',
        'chords', 'texture', 'cinematic', 'minimal', 'dub', 'snare', 'hihat', 'hat', 'percussion',
    ]),
];

/**
 * Deterministic 128-dim Int8 quantized embedding table matching the exact memory
 * layout of `bekko-static-embedding-v1` (`scripts/meaning-model.ts` -> `src/ai/meaning/words.ts`).
 */
export function buildSyntheticMeaningTable({ dims = 128, seed = 0x3ea114 }: SyntheticMeaningTableOptions = {}): Table {
    const random = seededRandom(seed);
    const pieces = new Map<string, number>();
    const rows = new Int8Array(MEANING_VOCAB.length * dims);
    const scales = new Float32Array(MEANING_VOCAB.length);

    for (let i = 0; i < MEANING_VOCAB.length; i++) {
        pieces.set(MEANING_VOCAB[i]!, i);
        scales[i] = Number((0.01 + random.float() * 0.04).toFixed(6));
        const base = i * dims;
        for (let d = 0; d < dims; d++) {
            rows[base + d] = random.int(-127, 127);
        }
    }

    return { pieces, rows, scales, dims };
}
