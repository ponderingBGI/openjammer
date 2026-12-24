/**
 * File > New Canvas on the core: everything on the canvas goes as one step,
 * nothing is asked first, and one undo brings all of it back. What the timeline
 * plays through stays: the song's tracks and the clock they run on.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import kinds from '../../../core/__tests__/fixtures/kinds';
import { FakeEngine } from '../../../core/__tests__/fakeEngine';
import { attachCoreGraph, type CoreGraphBinding, type CoreNotice } from '../../../core/coreGraph';
import { trackPatchLines } from '../../../core/coreSong';
import { CoreSession } from '../../../core/CoreSession';
import { docFromLines, type CoreDoc } from '../../../core/protocol';
import { loadLibrary, useDevices } from '../../../midi/deviceStore';
import type { Arrangement } from '../../../song/types';
import { useCanvasNavigationStore } from '../../../store/canvasNavigationStore';
import { useGraphStore } from '../../../store/graphStore';
import { useHistoryStore } from '../../../store/historyStore';
import { AppMenuBar } from '../AppMenuBar';

const PLAYED = [
    'node keys keys.in',
    'node synth audio.poly release=0.4',
    'node out audio.out volume=0.7',
    'wire keys.notes -> synth.notes',
    'wire synth.audio -> out.audio',
];

const SONG: Arrangement = {
    name: 'Song', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] },
    tracks: [{ id: 't1', name: 'One', ref: 'synth', clips: [] }, { id: 't2', name: 'Two', ref: 't2', clips: [] }],
};

let binding: CoreGraphBinding | null = null;
const notices: CoreNotice[] = [];

async function serve(patch: string[], layout: string[] = [], prepare?: (engine: FakeEngine) => void) {
    const engine = new FakeEngine(patch);
    engine.layout = docFromLines(layout);
    engine.kinds = kinds.map((kind) => JSON.stringify(kind));
    prepare?.(engine);
    const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: engine.connect, reconnect: false });
    binding = attachCoreGraph(session);
    binding.onNotice((notice) => notices.push(notice));
    useHistoryStore.getState().clear();
    await session.connect();
    await binding.idle();
    return engine;
}

async function newCanvas() {
    render(<AppMenuBar />);
    fireEvent.click(screen.getByRole('button', { name: /^File/ }));
    fireEvent.click(screen.getByText('New Canvas'));
    await binding!.idle();
}

/** What a patch or a layout holds, whatever the order its lines came in. */
const held = (doc: CoreDoc) => ({
    nodes: Object.fromEntries([...doc.nodes].map(([id, node]) => [id, { kind: node.kind, sets: Object.fromEntries(node.sets) }])),
    wires: Object.fromEntries(doc.wires),
});

afterEach(() => {
    cleanup();
    binding?.detach();
    binding = null;
    notices.length = 0;
    useDevices.setState({ here: [], learned: {} });
    useCanvasNavigationStore.setState({ currentViewNodeId: null });
    useHistoryStore.getState().clear();
});

describe('File > New Canvas', () => {
    it('empties the canvas without asking, and one undo brings back its nodes, wires, values and places', async () => {
        const nativeConfirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
        const engine = await serve(PLAYED, ['node keys place x=10 y=20 key=2', 'node synth place x=300 y=20', 'node out place x=600 y=20']);
        const before = { patch: held(engine.patch), layout: held(engine.layout) };
        await newCanvas();

        expect(screen.queryByRole('alertdialog')).toBeNull();
        expect(nativeConfirm).not.toHaveBeenCalled();
        expect(notices).toEqual([]);
        expect(engine.patch.nodes.size).toBe(0);
        expect(engine.layout.nodes.size).toBe(0);
        expect(useGraphStore.getState().nodes.size).toBe(0);
        expect(useHistoryStore.getState().entries).toHaveLength(1);

        useHistoryStore.getState().undo();
        await binding!.idle();
        expect({ patch: held(engine.patch), layout: held(engine.layout) }).toEqual(before);
        expect([...useGraphStore.getState().nodes.keys()].sort()).toEqual(['keys', 'out', 'synth']);

        useHistoryStore.getState().redo();
        await binding!.idle();
        expect(engine.patch.nodes.size).toBe(0);
        nativeConfirm.mockRestore();
    });

    it('leaves the song its tracks and their clock, and nothing of a track\'s mix behind', async () => {
        const patch = docFromLines(PLAYED);
        const played = trackPatchLines(SONG, patch, new Set()).lines;
        // A track that recorded sound plays it through its own pan and speaker.
        const lines = [...PLAYED, ...played, 'node t3 timeline.track', 'node t3-pan audio.pan', 'node t3-out audio.out', 'wire transport.beat -> t3.clock', 'wire t3.audio -> t3-pan.audio', 'wire t3-pan.audio -> t3-out.audio', 'wire t3.pan -> t3-pan.pan', 'wire t3.gain -> t3-out.volume'];
        const engine = await serve(lines);
        const before = held(engine.patch);
        await newCanvas();

        expect([...engine.patch.nodes.keys()].sort()).toEqual(['t1', 't2', 't3', 'transport']);
        expect(Object.fromEntries(engine.patch.wires)).toEqual({ 't1.clock': 'transport.beat', 't2.clock': 'transport.beat', 't3.clock': 'transport.beat' });
        // Each track has its card again, to be wired to what comes next.
        expect([...useGraphStore.getState().nodes.keys()].sort()).toEqual(['t1', 't2', 't3', 'transport']);

        useHistoryStore.getState().undo();
        await binding!.idle();
        expect(held(engine.patch)).toEqual(before);
    });

    it('a transport no track runs on goes too', async () => {
        const engine = await serve(['node clock ctl.transport', 'node loop audio.looper', 'wire clock.beat -> loop.clock']);
        await newCanvas();
        expect(engine.patch.nodes.size).toBe(0);
    });

    it('a keyboard still plugged in comes back at its next key, with a synth and a speaker, and so it does after an undo of that', async () => {
        const engine = await serve(PLAYED);
        const kindsNow = () => [...engine.patch.nodes.values()].map(({ kind }) => kind).sort();
        const play = async () => {
            engine.tellAll('heard "Minilab3 MIDI" 90 3c 64');
            engine.tellAll('heard "Minilab3 MIDI" 80 3c 00');
            await new Promise((done) => setTimeout(done, 20));
            await binding!.idle();
        };
        await loadLibrary();
        engine.tellAll('midi here 1 "Minilab3 MIDI"');
        await play();
        expect(kindsNow()).toEqual(['audio.out', 'audio.poly', 'midi.in']);
        await newCanvas();
        expect(kindsNow()).toEqual([]);

        await play();
        expect(kindsNow()).toEqual(['audio.out', 'instrument.synth', 'midi.in']);
        expect(engine.patch.wires.size).toBeGreaterThanOrEqual(2);

        useHistoryStore.getState().undo();
        await binding!.idle();
        expect(kindsNow()).toEqual([]);
        await play();
        expect(kindsNow()).toEqual(['audio.out', 'instrument.synth', 'midi.in']);
    });

    it('on an empty canvas it does nothing, and adds no step to undo', async () => {
        const engine = await serve([]);
        await newCanvas();
        expect(engine.heard.filter(({ line }) => /^(layout )?del /.test(line))).toEqual([]);
        expect(notices).toEqual([]);
        expect(useHistoryStore.getState().entries).toEqual([]);
    });

    it('from inside a group it empties the whole canvas and comes back out', async () => {
        const engine = await serve([...PLAYED, 'node box group.box'], [], (fake) => {
            fake.kinds.push('{"id":"group.box","dir":"/song/kinds/group.box","patch":true,"in":[],"out":[]}');
            fake.reply = (line) => (line === 'inside group.box' ? ['is node gen ctl.lfo'] : line === 'inside group.box layout' ? [] : null);
        });
        useCanvasNavigationStore.setState({ currentViewNodeId: 'box' });
        await binding!.idle();
        expect(useGraphStore.getState().nodes.has('box/gen')).toBe(true);
        await newCanvas();
        expect(engine.patch.nodes.size).toBe(0);
        expect(useCanvasNavigationStore.getState().currentViewNodeId).toBeNull();
    });
});
