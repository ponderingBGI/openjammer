import './benchEnv';
import { test } from 'vitest';
import { Meanings, type Table, type Thing } from '../ai/meaning/words';
import { searched as searchedFn, shelfRows as shelfRowsFn, tagChoices as tagChoicesFn } from '../components/Library/shelf';
import { seededRandom } from '../song/fixtures/prng';
import type { Folder, FolderSound, Said } from '../store/folderStore';

function assertBench(condition: unknown, message: string): asserts condition {
    if (!condition) throw new Error(`benchmark invariant: ${message}`);
}

const GENRES = ['Deep House', 'Techno', 'Ambient', 'Drum and Bass', 'Lo-Fi', 'Synthwave', 'Jazz', 'Funk'] as const;
const CATS = ['Drums/Kicks', 'Drums/Snares', 'Bass/Sub', 'Synths/Pads', 'Synths/Leads', 'Keys/Piano', 'Vocals/Chops', 'FX/Risers'] as const;
const ADJS = ['Warm', 'Dark', 'Dusty', 'Punchy', 'Lush', 'Analog', 'Crisp', 'Deep', 'Vintage', 'Wide'] as const;
const NOUNS = ['Kick', 'Snare', 'Hat', 'Loop', 'Pad', 'Lead', 'Bass', 'Chord', 'Piano', 'Vocal'] as const;
const KEYS = ['C', 'Cm', 'D', 'Dm', 'E', 'Em', 'F', 'G', 'A', 'Am'] as const;

function buildLibrary(count: number): { folders: Folder[]; said: Record<string, Said>; things: Thing[] } {
    const rng = seededRandom(0x5e41c4);
    const folderCount = 4;
    const perFolder: FolderSound[][] = Array.from({ length: folderCount }, () => []);
    const said: Record<string, Said> = {};
    const things: Thing[] = new Array<Thing>(count);

    for (let i = 0; i < count; i++) {
        const f = i % folderCount;
        const genre = GENRES[rng.int(0, GENRES.length - 1)]!;
        const cat = CATS[rng.int(0, CATS.length - 1)]!;
        const adj = ADJS[rng.int(0, ADJS.length - 1)]!;
        const noun = NOUNS[rng.int(0, NOUNS.length - 1)]!;
        const bpm = 80 + rng.int(0, 100);
        const key = KEYS[rng.int(0, KEYS.length - 1)]!;
        const path = `0${(i % 9) + 1} - ${genre}/${cat}/${adj}_${noun}_${bpm}bpm_${key}_${i}.wav`;
        perFolder[f]!.push({
            path,
            size: 192_044,
            modified: 1_700_000_000_000 + i * 1_000,
            seconds: 2.0,
            bpm,
            key,
            read: 2,
        });
        if (i % 30 === 0) said[`f${f}/${path}`] = { more: [genre.toLowerCase(), adj.toLowerCase()] };
        things[i] = {
            id: `f${f}/${path}`,
            says: [`${adj.toLowerCase()} ${noun.toLowerCase()}`, `${genre.toLowerCase()} ${cat.toLowerCase().replace('/', ' ')}`],
        };
    }

    const folders: Folder[] = perFolder.map((sounds, f) => ({
        id: `f${f}`,
        name: `Pack ${f + 1} ${GENRES[f]}`,
        place: { app: `/music/pack-${f + 1}` },
        sounds,
    }));
    return { folders, said, things };
}

function buildMeaningTable(dims = 128): Table {
    const vocab = [
        ...new Set([
            ...GENRES.flatMap((g) => g.toLowerCase().split(/\s+/)),
            ...CATS.flatMap((c) => c.toLowerCase().split(/[/\s]+/)),
            ...ADJS.map((a) => a.toLowerCase()),
            ...NOUNS.map((n) => n.toLowerCase()),
        ]),
    ];
    const rng = seededRandom(0x128128);
    const pieces = new Map(vocab.map((w, i) => [w, i]));
    const rows = new Int8Array(vocab.length * dims);
    const scales = new Float32Array(vocab.length);
    for (let i = 0; i < vocab.length; i++) {
        scales[i] = 0.02 + rng.float() * 0.03;
        for (let d = 0; d < dims; d++) rows[i * dims + d] = rng.int(-127, 127);
    }
    return { pieces, rows, scales, dims };
}

const shelfRows = shelfRowsFn;
const searched = searchedFn;
const tagChoices = tagChoicesFn;

const lib5k = buildLibrary(5_000);
const rows5k = shelfRows([], lib5k.folders, lib5k.said);
const always5k = new Set(lib5k.folders.map((f) => f.name.toLowerCase().replace(/\s+/g, '')));
const table = buildMeaningTable(128);
const meanings2k = new Meanings(table);
meanings2k.hold(lib5k.things.slice(0, 2_000));

const FAST_BENCH = { iterations: 10, warmupIterations: 2, time: 200 };

test('library and semantic search', async ({ bench }) => {
    await bench('shelfRows(5k items, warm re-sort)', () => {
        const result = shelfRows([], lib5k.folders, lib5k.said);
        assertBench(result.length === 5_000, `expected 5000 rows, got ${result.length}`);
    }).run(FAST_BENCH);

    await bench('searched(5k items, "warm pad")', () => {
        const result = searched(rows5k, { words: 'warm pad', tags: [] });
        assertBench(result.length > 0, 'text search returned 0 hits');
    }).run(FAST_BENCH);

    await bench('searched(5k items, "120-128 Am" + tag)', () => {
        const result = searched(rows5k, { words: '120-128 Am', tags: ['deephouse'] });
        assertBench(result.length >= 0, 'faceted search failed');
    }).run(FAST_BENCH);

    await bench('tagChoices(5k items, full facet scan)', () => {
        const result = tagChoices(rows5k, [], always5k);
        assertBench(result.length > 0, 'tagChoices returned 0 tags');
    }).run(FAST_BENCH);

    await bench('Meanings.near(2k items x 128d)', () => {
        const result = meanings2k.near('dark analog pad');
        assertBench(Array.isArray(result), 'near did not return array');
    }).run(FAST_BENCH);
});
