import { test } from 'vitest';
import { virtualizationWindow } from '../components/Arrangement/geometry';
import { buildDenseEdit, buildHundredTracks } from '../song/fixtures';
import { seededRandom } from '../song/fixtures/prng';
import { normalizeArrangement } from '../song/normalize';
import { getGridLadder } from '../song/rulerMarks';
import { applyVerbs, type Verb } from '../song/verbs';
import {
    registerHistoryDriver,
    useHistoryStore,
    type EditVerb,
    type HistoryScope,
} from '../store/historyStore';

function assertBench(condition: unknown, message: string): asserts condition {
    if (!condition) throw new Error(`benchmark invariant: ${message}`);
}

const hundredTracks = buildHundredTracks();
const denseEdit = buildDenseEdit();

const verbRandom = seededRandom(0x72b5_1000);
const denseTrackIds = denseEdit.tracks.map((track) => track.id!);
const verbStorm: Verb[] = Array.from({ length: 1_000 }, (_, index) => {
    const trackId = denseTrackIds[verbRandom.int(0, denseTrackIds.length - 1)]!;
    switch (index % 5) {
        case 0: return { kind: 'setTrackMute', trackId, mute: verbRandom.int(0, 1) === 1 };
        case 1: return { kind: 'setTrackSolo', trackId, solo: verbRandom.int(0, 1) === 1 };
        case 2: return { kind: 'setTrackGain', trackId, gainDb: verbRandom.int(-240, 60) / 10 };
        case 3: return { kind: 'setTrackPan', trackId, pan: verbRandom.int(-100, 100) / 100 };
        default: return { kind: 'setTrackName', trackId, name: `Storm ${verbRandom.int(0, 99)}` };
    }
});

test('editing control plane', async ({ bench }) => {
    await bench('applyVerbs(denseEdit, 1k mixed verbs)', () => {
        const result = applyVerbs(denseEdit, verbStorm);
        assertBench(result.inverse.length === 1_000, `verb storm produced ${result.inverse.length} inverses`);
        assertBench(result.next.tracks.length === denseEdit.tracks.length, 'verb storm lost tracks');
        assertBench(result.next !== denseEdit, 'verb storm returned its input');
    }).run();

    const historyTransactions: Array<{
        verbs: EditVerb[];
        inverse: EditVerb[];
        scope: HistoryScope;
    }> = Array.from({ length: 500 }, (_, index) => {
        if (index % 2 === 0) {
            return {
                verbs: [{ domain: 'graph', verb: { kind: 'moveNode', nodeId: `node-${index % 16}`, position: { x: index, y: -index } } }],
                inverse: [{ domain: 'graph', verb: { kind: 'moveNode', nodeId: `node-${index % 16}`, position: { x: index - 1, y: 1 - index } } }],
                scope: 'graph',
            };
        }
        const trackId = denseTrackIds[index % denseTrackIds.length]!;
        return {
            verbs: [{ domain: 'arrangement', verb: { kind: 'setTrackGain', trackId, gainDb: -(index % 24) } }],
            inverse: [{ domain: 'arrangement', verb: { kind: 'setTrackGain', trackId, gainDb: -((index - 1) % 24) } }],
            scope: 'arrangement',
        };
    });
    let dispatchedHistoryVerbs = 0;
    registerHistoryDriver((verbs) => { dispatchedHistoryVerbs += verbs.length; });

    await bench('historyStore interleave(500 transactions + undo/redo sweeps)', () => {
        const history = useHistoryStore.getState();
        history.clear();
        dispatchedHistoryVerbs = 0;
        for (let index = 0; index < historyTransactions.length; index++) {
            const transaction = historyTransactions[index]!;
            const current = useHistoryStore.getState();
            current.begin(`Transaction ${index}`, transaction.scope);
            useHistoryStore.getState().record(transaction.verbs, transaction.inverse, undefined, transaction.scope);
            useHistoryStore.getState().commit();
        }
        for (let index = 0; index < 125; index++) useHistoryStore.getState().undo();
        for (let index = 0; index < 75; index++) useHistoryStore.getState().redo();
        const result = useHistoryStore.getState();
        assertBench(result.entries.length === 500, `history retained ${result.entries.length} transactions`);
        assertBench(result.cursor === 450, `history cursor ended at ${result.cursor}`);
        assertBench(dispatchedHistoryVerbs === 200, `history dispatched ${dispatchedHistoryVerbs} verbs`);
    }).run();
});

const normalizedHundredTracks = normalizeArrangement(hundredTracks);

test('normalization', async ({ bench }) => {
    await bench('normalize(hundredTracks) idempotent second pass', () => {
        const result = normalizeArrangement(normalizedHundredTracks);
        assertBench(result.tracks.length === 100, 'normalization lost tracks');
        assertBench(Object.keys(result.sources ?? {}).length === 2_000, 'normalization lost sources');
        assertBench(result.idCounter === normalizedHundredTracks.idCounter, 'second pass advanced the id counter');
    }).run();
});

const ZOOM_LEVELS = [
    0.001, 0.0015, 0.002, 0.003, 0.0045, 0.006, 0.008, 0.012, 0.018, 0.026,
    0.038, 0.055, 0.08, 0.12, 0.18, 0.26, 0.38, 0.55, 0.8, 1.2,
] as const;
const hundredTrackHeights = hundredTracks.tracks.map((track) => 72 + ((track.automation?.length ?? 0) > 0 ? 96 : 0));
const scrollSweep = Array.from({ length: 240 }, (_, index) => ({
    left: index * 1_280,
    top: index * 73,
    width: 1_440,
    height: 900,
}));

test('arrangement viewport math', async ({ bench }) => {
    await bench('grid ladder across 20 zoom levels', () => {
        const results = ZOOM_LEVELS.map((pxPerTick) => getGridLadder(pxPerTick * 3_840, 4, 'adaptive'));
        assertBench(results.length === 20, 'grid ladder skipped a zoom level');
        assertBench(results[0]!.barStride === 4 && results.at(-1)!.drawSubdivisions, 'grid ladder did not span coarse-to-fine detail');
    }).run();

    await bench('virtualization window across scroll sweep', () => {
        let checksum = 0;
        let finalWindow = { firstLane: 0, lastLane: 0 };
        for (const view of scrollSweep) {
            finalWindow = virtualizationWindow(hundredTrackHeights, view, 0.08, 200, 46);
            checksum += finalWindow.firstLane + finalWindow.lastLane;
        }
        assertBench(checksum > 10_000, `virtualization checksum was ${checksum}`);
        assertBench(finalWindow.lastLane <= 100 && finalWindow.lastLane > finalWindow.firstLane, 'virtualization returned an invalid lane range');
    }).run();
});
