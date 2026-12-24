/** What is done to a card by its name. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GraphNode } from '../../../engine/types';
import { buildPaletteCtx } from '../../../store/actionContext';
import { _resetForTests, register } from '../../../store/commandRegistry';
import { useGraphStore } from '../../../store/graphStore';
import { usePaletteLearningStore } from '../../../store/paletteLearningStore';
import { commandNamed, fittingCommands } from '../commands';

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

    it('is muted by what people call it, and heard again', () => {
        say('mute mic');
        expect(updated).toHaveBeenLastCalledWith('in', { mute: 1 });
        say('unmute speaker');
        expect(updated).toHaveBeenLastCalledWith('out', { isMuted: false });
        // It is muted already, and a piano has no such button.
        expect(fitting('mute speaker')).toEqual([]);
        expect(fitting('mute piano')).toEqual([]);
    });

    it('comes after a command of just that name', () => {
        register({ id: 'other', title: 'Open Piano', group: 'Projects', targets: ['global'], run: vi.fn() });
        expect(fittingCommands('open piano', buildPaletteCtx())[0]!.action.id).toBe('other');
    });

    it('is meant when it is said aloud', () => {
        expect(commandNamed('Go to the piano.', buildPaletteCtx())?.title).toBe('Open Piano');
    });
});
