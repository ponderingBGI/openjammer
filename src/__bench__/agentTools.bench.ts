import './benchEnv';
import { test } from 'vitest';
import { planAll as planAllFn, printLevels as printLevelsFn } from '../ai/ask/levels';
import { planMusic as planMusicFn, splitMusic as splitMusicFn, type Players } from '../ai/ask/music';
import type { CoreInside } from '../core/CoreSession';
import { placeOf as placeOfFn, type CoreModel } from '../core/projection';
import type { CoreNode, Kind } from '../core/protocol';
import { describeArrangement as describeArrangementFn } from '../song/describe';
import { buildHundredTracks } from '../song/fixtures';
import { normalizeArrangement } from '../song/normalize';

function assertBench(condition: unknown, message: string): asserts condition {
    if (!condition) throw new Error(`benchmark invariant: ${message}`);
}

function buildAgentModel(voices: number): CoreModel {
    const kinds = new Map<string, Kind>([
        [
            'audio.saw',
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
        ],
        [
            'audio.lowpass',
            {
                id: 'audio.lowpass',
                dir: null,
                shipped: true,
                switched: true,
                in: [
                    { name: 'audio', flow: 'stream', type: 'audio' },
                    { name: 'cutoff', flow: 'value', type: 'number', default: 1200, min: 20, max: 20_000, unit: 'Hz' },
                ],
                out: [{ name: 'audio', flow: 'stream', type: 'audio' }],
            },
        ],
        [
            'audio.out',
            {
                id: 'audio.out',
                dir: null,
                shipped: true,
                in: [{ name: 'audio', flow: 'stream', type: 'audio' }],
                out: [],
            },
        ],
    ]);
    const nodes = new Map<string, CoreNode>();
    const wires = new Map<string, string>();
    const layoutNodes = new Map<string, CoreNode>();
    for (let v = 0; v < voices; v++) {
        nodes.set(`o${v}`, { kind: 'audio.saw', sets: new Map([['freq', String(110 + v * 3)]]) });
        nodes.set(`f${v}`, { kind: 'audio.lowpass', sets: new Map([['cutoff', '1200']]) });
        layoutNodes.set(`o${v}`, { kind: 'layout', sets: new Map([['x', '0'], ['y', String(v * 140)]]) });
        layoutNodes.set(`f${v}`, { kind: 'layout', sets: new Map([['x', '240'], ['y', String(v * 140)]]) });
        wires.set(`f${v}.audio`, `o${v}.audio`);
    }
    nodes.set('master', { kind: 'audio.out', sets: new Map() });
    layoutNodes.set('master', { kind: 'layout', sets: new Map([['x', '520'], ['y', '0']]) });
    wires.set('master.audio', 'f0.audio');
    return { kinds, patch: { nodes, wires }, layout: { nodes: layoutNodes, wires: new Map() } };
}

const printLevels = printLevelsFn;
const planAll = planAllFn;
const placeOf = placeOfFn;
const describeArrangement = describeArrangementFn;
const splitMusic = splitMusicFn;
const planMusic = planMusicFn;

const emptyInsides: ReadonlyMap<string, CoreInside> = new Map();
const emptyClaimed = new Set<string>();
const model201 = buildAgentModel(100); // 201 nodes
const patchEdit = 'set o0.freq 440\nset f0.cutoff 1800\nnode fx_new audio.lowpass cutoff=900\nwire f0.audio -> fx_new.audio';

const hundredTracks = normalizeArrangement(buildHundredTracks());
const targetTrack = hundredTracks.tracks[0]!;
const refSet = new Set(hundredTracks.tracks.map((t) => t.ref));
const players: Players = {
    kindOf: () => 'instrument.synth',
    instruments: () => hundredTracks.tracks.map((t) => t.ref),
    whyNot: (node) => (refSet.has(node) ? null : `there is no node ${node}`),
    taken: (id) => refSet.has(id),
    whyNoLane: () => null,
    shared: () => ({ refused: 'not used' }),
    reaches: () => false,
    reach: () => undefined,
};
const musicEdit = `notes ${targetTrack.id} 1 C4:1 E4:1 G4:1 B4:1\nset ${targetTrack.id}.pan 0.2`;

const FAST_BENCH = { iterations: 8, warmupIterations: 2, time: 200 };

test('agent tools on large patches and songs', async ({ bench }) => {
    await bench('printLevels(201 nodes, look patch)', () => {
        const text = printLevels(model201, emptyInsides);
        assertBench(text.length > 1_000, 'printLevels returned unexpectedly short text');
    }).run(FAST_BENCH);

    await bench('planAll(201 nodes, 4-line targeted patch edit)', () => {
        const res = planAll(model201, emptyInsides, emptyClaimed, patchEdit, () => ({
            placeOf: (id) => placeOf(model201.layout, id),
        }));
        assertBench(!('refused' in res), 'planAll refused valid edit');
    }).run(FAST_BENCH);

    await bench('describeArrangement(hundredTracks, read_song)', () => {
        const text = describeArrangement(hundredTracks);
        assertBench(text.length > 10_000, 'describeArrangement returned unexpectedly short text');
    }).run(FAST_BENCH);

    let mint = 0;
    await bench('splitMusic + planMusic(hundredTracks, 1-bar edit)', () => {
        const split = splitMusic(musicEdit, hundredTracks);
        assertBench(!('refused' in split), 'splitMusic refused valid edit');
        const planned = planMusic(hundredTracks, split.ops, players, (p) => `${p}-b${++mint}`);
        assertBench(!('refused' in planned), 'planMusic refused valid edit');
    }).run(FAST_BENCH);
});
