import './benchEnv';
import { test } from 'vitest';
import { waysAround as waysAroundFn, type CableRun } from '../components/Canvas/cableWays';
import {
    emptyOverlay,
    keepUnchanged as keepUnchangedFn,
    projectGraph as projectGraphFn,
    type CoreModel,
} from '../core/projection';
import type { CoreNode, Kind } from '../core/protocol';
import type { CardBox } from '../utils/spawnPlacement';

function assertBench(condition: unknown, message: string): asserts condition {
    if (!condition) throw new Error(`benchmark invariant: ${message}`);
}

function makeKinds(): Map<string, Kind> {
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
            id: 'audio.out',
            dir: null,
            shipped: true,
            in: [{ name: 'audio', flow: 'stream', type: 'audio' }],
            out: [],
        },
    ];
    return new Map(list.map((k) => [k.id, k]));
}

function buildBenchModel(voices: number): CoreModel {
    const kinds = makeKinds();
    const nodes = new Map<string, CoreNode>();
    const wires = new Map<string, string>();
    const layoutNodes = new Map<string, CoreNode>();
    const place = (id: string, x: number, y: number) => {
        layoutNodes.set(id, { kind: 'layout', sets: new Map([['x', String(x)], ['y', String(y)]]) });
    };

    for (let v = 0; v < voices; v++) {
        const y = v * 150;
        nodes.set(`o${v}`, { kind: 'audio.saw', sets: new Map([['freq', String(55 + v * 4)], ['level', '0.1']]) });
        nodes.set(`f${v}`, { kind: 'audio.lowpass', sets: new Map([['cutoff', String(400 + (v % 10) * 200)]]) });
        nodes.set(`g${v}`, { kind: 'audio.gain', sets: new Map([['gain', '0.85']]) });
        nodes.set(`m${v}`, { kind: 'audio.mix', sets: new Map() });
        place(`o${v}`, 0, y);
        place(`f${v}`, 240, y);
        place(`g${v}`, 480, y);
        place(`m${v}`, 720, y);
        wires.set(`f${v}.audio`, `o${v}.audio`);
        wires.set(`g${v}.audio`, `f${v}.audio`);
        wires.set(`m${v}.a`, `g${v}.audio`);
        if (v > 0) wires.set(`m${v}.b`, `m${v - 1}.audio`);
    }
    nodes.set('master', { kind: 'audio.out', sets: new Map() });
    place('master', 980, voices * 75);
    wires.set('master.audio', `m${voices - 1}.audio`);
    return { kinds, patch: { nodes, wires }, layout: { nodes: layoutNodes, wires: new Map() } };
}

function buildCableGrid(cols: number, rows: number): { cards: Map<string, CardBox>; runs: CableRun[] } {
    const cards = new Map<string, CardBox>();
    const runs: CableRun[] = [];
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            const id = `c_${r}_${c}`;
            cards.set(id, { x: c * 280, y: r * 170, width: 180, height: 110 });
        }
    }
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols - 2; c++) {
            const from = `c_${r}_${c}`;
            const to = `c_${(r + 1) % rows}_${c + 2}`;
            const fc = cards.get(from)!;
            const tc = cards.get(to)!;
            runs.push({
                key: `${from}->${to}`,
                from,
                to,
                start: { x: fc.x + fc.width, y: fc.y + 55 },
                end: { x: tc.x, y: tc.y + 55 },
            });
        }
        // Add a loopback cable per row
        const from = `c_${r}_${cols - 1}`;
        const to = `c_${r}_0`;
        const fc = cards.get(from)!;
        const tc = cards.get(to)!;
        runs.push({
            key: `loop_${r}`,
            from,
            to,
            start: { x: fc.x + fc.width, y: fc.y + 80 },
            end: { x: tc.x, y: tc.y + 30 },
        });
    }
    return { cards, runs };
}

const projectGraph = projectGraphFn;
const keepUnchanged = keepUnchangedFn;
const waysAround = waysAroundFn;

const model100 = buildBenchModel(25); // 101 nodes, 100 wires
const model250 = buildBenchModel(62); // 249 nodes, 248 wires
const overlay250 = emptyOverlay();
const slice250 = projectGraph(model250, overlay250);
const cableGrid = buildCableGrid(10, 12); // 120 cards, 108 crossing + loopback cables

const visible100 = projectGraph(model100, emptyOverlay()).nodes.size;
const visible250 = slice250.nodes.size;
const expectedRouted = waysAround(cableGrid.runs, cableGrid.cards).size;
assertBench(visible100 === 77, `expected 77 visible nodes (101 - 24 backstage mixes), got ${visible100}`);
assertBench(visible250 === 188, `expected 188 visible nodes (249 - 61 backstage mixes), got ${visible250}`);
assertBench(expectedRouted > 50, `expected >50 obstacle-routed cables, got ${expectedRouted}`);

const FAST_BENCH = { iterations: 12, warmupIterations: 2, time: 200 };

test('graph projection and cable routing', async ({ bench }) => {
    await bench('projectGraph(101 patch nodes, 77 visible, cold)', () => {
        const result = projectGraph(model100, emptyOverlay());
        assertBench(result.nodes.size === visible100, `expected ${visible100} nodes, got ${result.nodes.size}`);
    }).run(FAST_BENCH);

    let flip = false;
    await bench('projectGraph + keepUnchanged(249 patch nodes, 1 knob change)', () => {
        flip = !flip;
        model250.patch.nodes.get('o0')!.sets.set('freq', flip ? '110' : '220');
        const next = keepUnchanged(slice250, projectGraph(model250, overlay250));
        assertBench(next.nodes.size === visible250, `expected ${visible250} nodes, got ${next.nodes.size}`);
    }).run(FAST_BENCH);

    await bench('cableWays.waysAround(120 cards, 108 crossing + loopback cables)', () => {
        const result = waysAround(cableGrid.runs, cableGrid.cards);
        assertBench(result.size === expectedRouted, `routed ${result.size}, expected ${expectedRouted}`);
    }).run(FAST_BENCH);
});
