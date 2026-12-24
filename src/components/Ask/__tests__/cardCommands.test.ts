/** What is done to a card by its name. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GraphNode } from '../../../engine/types';
import { buildPaletteCtx } from '../../../store/actionContext';
import { _resetForTests, register, registerAll } from '../../../store/commandRegistry';
import { useGraphStore } from '../../../store/graphStore';
import { usePaletteLearningStore } from '../../../store/paletteLearningStore';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { LOOPING } from '../../../core/loopMemory';
import { useCoreLive } from '../../../core/coreLiveStore';
import { cardsTaking, newestTake } from '../cardCommands';
import { commandNamed, fittingCommands } from '../commands';
import { songCommands } from '../songCommands';

const card = (id: string, coreKind: string, name: string, data = {}): [string, GraphNode] =>
    [id, { id, type: 'container', name, category: 'routing', position: { x: 0, y: 0 }, data: { coreKind, ...data }, ports: [], parentId: null, childIds: [] } as unknown as GraphNode];
const nodes = new Map([
    card('piano', 'instrument.piano', 'Piano'),
    card('synth', 'instrument.synth', 'Synth'),
    card('synth2', 'instrument.synth', 'Synth'),
    card('in', 'audio.in', 'Microphone'),
    card('out', 'audio.out', 'Speaker', { isMuted: true }),
]);
const fitting = (words: string) => fittingCommands(words, buildPaletteCtx()).map(({ action, named }) => [action.title, named]);
const say = (words: string) => fittingCommands(words, buildPaletteCtx())[0]!.action.run(buildPaletteCtx());
const deleted = vi.fn();
const updated = vi.fn();
const before = useGraphStore.getState();

beforeEach(() => {
    _resetForTests();
    usePaletteLearningStore.getState().resetAll();
    vi.clearAllMocks();
    register({ id: 'piano', title: 'Add Piano', group: 'Instruments', targets: ['global'], run: vi.fn() });
    useGraphStore.setState({
        nodes, selectedNodeIds: new Set(),
        getNodesAtLevel: () => [...nodes.values()],
        deleteSelected: () => deleted([...useGraphStore.getState().selectedNodeIds]),
        updateNodeData: updated,
    });
});
afterEach(() => {
    useGraphStore.setState(before, true);
    _resetForTests();
});

describe('a card, by its name', () => {
    it('is not what its name alone means: that adds one', () => {
        expect(fitting('piano')).toEqual([['Add Piano', true]]);
    });

    it('is taken out, also when it is only pointed at or not yet typed to the end', () => {
        for (const words of ['remove piano', 'delete the piano', 'remove pi']) {
            expect(fitting(words)[0], words).toEqual(['Remove Piano', true]);
            say(words);
            expect(deleted).toHaveBeenLastCalledWith(['piano']);
        }
        expect(fitting('remove banjo')).toEqual([]);
    });

    it('is the chosen one of two with one name, else the last that was added', () => {
        say('remove synth');
        expect(deleted).toHaveBeenLastCalledWith(['synth2']);
        useGraphStore.setState({ selectedNodeIds: new Set(['synth']) });
        say('remove synth');
        expect(deleted).toHaveBeenLastCalledWith(['synth']);
    });

    it('is meant by its sort where no other has just that name', () => {
        const grand = card('grand', 'instrument.electric-grand', 'Electric piano');
        useGraphStore.setState({ getNodesAtLevel: () => [...nodes.values(), grand[1]] });
        say('remove piano');
        expect(deleted).toHaveBeenLastCalledWith(['piano']);
        useGraphStore.setState({ getNodesAtLevel: () => [grand[1]] });
        say('remove piano');
        expect(deleted).toHaveBeenLastCalledWith(['grand']);
    });

    it('is muted by what people call it, and heard again', () => {
        say('mute mic');
        expect(updated).toHaveBeenLastCalledWith('in', { mute: 1 });
        say('unmute speaker');
        expect(updated).toHaveBeenLastCalledWith('out', { isMuted: false });
        // It is muted already, and a piano has no such button.
        expect(fitting('mute speaker')).toEqual([]);
        expect(fitting('mute piano')).toEqual([]);
    });

    it('is off or on, said before or behind its name: an effect leaves the sound, and what makes one is muted', () => {
        const switched = (...ins: object[]) => ({ switched: true, in: ins, out: [{ name: 'audio', flow: 'stream', type: 'audio' }] });
        const kinds = new Map([['audio.reverb', switched({ name: 'audio', flow: 'stream', type: 'audio' })], ['instrument.drums', switched()]]);
        useCoreRuntime.setState({ binding: { session: { kinds }, model: () => undefined } as never });
        const show = (on: number, driven = {}) => useGraphStore.setState({ nodes: new Map([card('verb', 'audio.reverb', 'Reverb', { on, ...driven }), card('drums', 'instrument.drums', 'Drums', { on })]), getNodesAtLevel: () => [...useGraphStore.getState().nodes.values()] });
        show(1);
        for (const words of ['reverb off', 'turn the reverb off', 'turn off the reverb', 'bypass reverb', 'no reverb']) expect(fitting(words)[0], words).toEqual(['Switch off Reverb', true]);
        for (const words of ['drums off', 'drums out', 'turn off the drums']) expect(fitting(words)[0], words).toEqual(['Mute Drums', true]);
        expect(fitting('reverb on')).toEqual([]);
        say('reverb off');
        expect(updated).toHaveBeenLastCalledWith('verb', { on: 0 });
        show(0);
        for (const words of ['reverb on', 'turn the reverb back on', 'bring back the reverb']) expect(fitting(words)[0], words).toEqual(['Switch on Reverb', true]);
        for (const words of ['drums in', 'bring the drums back']) expect(fitting(words)[0], words).toEqual(['Unmute Drums', true]);
        // A cable turns it.
        show(1, { coreDriven: { on: 'pad.value' } });
        expect(fitting('reverb off')).toEqual([]);
        useCoreRuntime.setState({ binding: null });
    });

    it('is every speaker, when everything is muted or heard again', () => {
        registerAll(songCommands());
        expect(fitting('mute everything')).toEqual([]);
        say('unmute everything');
        expect(updated.mock.calls).toEqual([['out', { isMuted: false }]]);
        useGraphStore.setState({ getNodesAtLevel: () => [...nodes.values(), card('two', 'audio.out', 'Speaker')[1], card('three', 'audio.out', 'Speaker')[1]] });
        say('mute all');
        expect(updated.mock.calls.slice(1)).toEqual([['out', { isMuted: true }], ['two', { isMuted: true }], ['three', { isMuted: true }]]);
    });

    it('is a looper or a recorder: recorded on, stopped, played and cleared as its own buttons do, when they would do something', async () => {
        const said = new Map<string, string>();
        const fire = vi.fn(async (_ref: string) => ({ ok: true, lines: [], reasons: [] }));
        const session = { kinds: new Map(), patch: { nodes: new Map(), wires: new Map() }, fire };
        useCoreRuntime.setState({ hub: { get: (ref: string) => said.get(ref) } as never, binding: { session, model: () => undefined } as never });
        useGraphStore.setState({ getNodesAtLevel: () => [...nodes.values(), card('loop', 'audio.looper', 'Looper')[1], card('tape', 'audio.recorder', 'Recorder')[1]] });
        const done = async (words: string) => {
            fire.mockClear();
            say(words);
            await new Promise((resolve) => setTimeout(resolve, 0));
            return fire.mock.calls.map(([ref]) => ref);
        };
        try {
            for (const words of ['stop looper', 'play looper', 'clear looper', 'stop recorder']) expect(fitting(words), words).toEqual([]);
            for (const words of ['record looper', 'record on the looper', 'start loop', 'overdub looper']) expect(await done(words), words).toEqual(['loop.press']);
            expect(await done('record recorder')).toEqual(['tape.start']);
            said.set('loop.state', String(LOOPING.playing)).set('loop.kept', '1').set('tape.recording', '1');
            expect(fitting('record recorder')).toEqual([]);
            expect([await done('stop looper'), await done('clear the looper'), await done('stop recorder')]).toEqual([['loop.stop'], ['loop.clear'], ['tape.stop']]);
            said.set('loop.state', String(LOOPING.stopped));
            expect(await done('start looper')).toEqual(['loop.play']);
            expect(await done('overdub looper')).toEqual(['loop.play', 'loop.press']);
            expect(cardsTaking().map(({ id }) => id)).toEqual(['tape']);
        } finally {
            useCoreRuntime.setState({ hub: null, binding: null });
        }
    });

    it('ends a loop before the take of the whole set', async () => {
        registerAll(songCommands());
        const said = new Map([['loop.state', String(LOOPING.firstTake)], ['tape.recording', '1']]);
        const fire = vi.fn((_ref: string) => Promise.resolve({ ok: true, lines: [], reasons: [] }));
        const [, tape] = card('tape', 'audio.recorder', 'Recorder');
        const both = new Map([card('loop', 'audio.looper', 'Looper'), ['tape', { ...tape, ports: [{ id: 'audio', follows: 'out.audio' }] } as unknown as GraphNode]]);
        useGraphStore.setState({ nodes: both, getNodesAtLevel: () => [...both.values()] });
        useCoreRuntime.setState({ hub: { get: (ref: string) => said.get(ref) } as never, binding: { session: { patch: { nodes: new Map(), wires: new Map() }, fire, kinds: new Map() }, model: () => undefined } as never });
        const ended = async () => {
            fire.mockClear();
            say('stop recording');
            await new Promise((resolve) => setTimeout(resolve, 0));
            return fire.mock.calls.map(([ref]) => ref.split('.')[0]);
        };
        try {
            expect(await ended()).toEqual(['loop']);
            said.set('loop.state', String(LOOPING.playing));
            expect(await ended()).toEqual(['tape']);
        } finally {
            useCoreRuntime.setState({ hub: null, binding: null });
        }
    });

    it('records all that is heard, with a recorder that hears the speaker, or with a new one', async () => {
        registerAll(songCommands());
        const said = new Map<string, string>();
        const fire = vi.fn((_ref: string) => Promise.resolve({ ok: true, lines: [], reasons: [] }));
        const tape = (id: string) => {
            const [key, node] = card(id, 'audio.recorder', 'Recorder');
            return [key, { ...node, ports: [{ id: 'audio', follows: 'out.audio' }] } as unknown as GraphNode] as const;
        };
        const wires = new Map<string, string>();
        const addWanted = vi.fn(() => {
            useGraphStore.setState({ nodes: new Map([...nodes, tape('new')]), getNodesAtLevel: () => [...nodes.values(), tape('new')[1]] });
            return Promise.resolve('new');
        });
        useCoreRuntime.setState({ hub: { get: (ref: string) => said.get(ref) } as never, binding: { session: { patch: { nodes: new Map(), wires }, fire, kinds: new Map() }, model: () => undefined, addWanted } as never });
        const recorded = async () => {
            say('record my set');
            await vi.waitFor(() => expect(fire).toHaveBeenCalled());
            return fire.mock.calls.splice(0).map(([ref]) => ref);
        };
        try {
            expect(await recorded()).toEqual(['new.start']);
            expect(await recorded()).toEqual(['new.start']);
            expect(addWanted).toHaveBeenCalledOnce();
            said.set('new.recording', '1');
            expect(fitting('record my set')).toEqual([]);
            // One with a cable takes only what comes through that.
            wires.set('new.audio', 'piano.audio');
            expect(await recorded()).toEqual(['new.start']);
            expect(addWanted).toHaveBeenCalledTimes(2);
        } finally {
            useCoreRuntime.setState({ hub: null, binding: null });
        }
    });

    it('gives its newest take to be heard or saved, once there is one', () => {
        registerAll(songCommands());
        const recorder = card('rec', 'audio.recorder', 'Recorder');
        const late = card('rec2', 'audio.recorder', 'Recorder');
        useGraphStore.setState({ getNodesAtLevel: () => [recorder[1], late[1]] });
        expect(newestTake()).toBeNull();
        expect(fitting('play the recording').map(([title]) => title)).not.toContain('Play the recording');
        const take = (seconds: number) => ({ constant: `blob:${String(seconds).repeat(64)}:take.wav`, seconds });
        try {
            useCoreLive.setState({ takes: { rec: [take(1), take(2)], rec2: [take(3)] } });
            for (const words of ['play the recording', 'listen to my set', 'play take']) expect(fitting(words)[0], words).toEqual(['Play the recording', true]);
            for (const words of ['save the recording', 'export recording', 'download take']) expect(fitting(words)[0], words).toEqual(['Save the recording', true]);
            expect(newestTake()).toEqual({ take: take(3), number: 1 });
            // The chosen one is meant before the last.
            useGraphStore.setState({ selectedNodeIds: new Set(['rec']) });
            expect(newestTake()).toEqual({ take: take(2), number: 2 });
        } finally {
            useCoreLive.setState({ takes: {} });
        }
    });

    it('comes after a command of just that name', () => {
        register({ id: 'other', title: 'Open Piano', group: 'Projects', targets: ['global'], run: vi.fn() });
        expect(fittingCommands('open piano', buildPaletteCtx())[0]!.action.id).toBe('other');
    });

    it('is meant when it is said aloud', () => {
        expect(commandNamed('Go to the piano.', buildPaletteCtx())?.title).toBe('Open Piano');
    });
});
