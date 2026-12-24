/** A dial turned by saying what is wanted, against the kinds as they ship. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import shipped from '../../../core/__tests__/fixtures/kinds';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { docFromLines, type Kind } from '../../../core/protocol';
import type { GraphNode } from '../../../engine/types';
import { useGraphStore } from '../../../store/graphStore';
import { dialSaid } from '../dialCommands';

const card = (id: string, coreKind: string, name: string, data = {}): GraphNode =>
    ({ id, type: 'container', name, category: 'routing', position: { x: 0, y: 0 }, data: { coreKind, ...data }, ports: [], parentId: null, childIds: [] }) as unknown as GraphNode;
const there = (...cards: GraphNode[]) => useGraphStore.setState({ nodes: new Map(cards.map((one) => [one.id, one])), selectedNodeIds: new Set(), getNodesAtLevel: () => cards });

const updated = vi.fn();
const [graph, runtime] = [useGraphStore.getState(), useCoreRuntime.getState()];
beforeEach(() => {
    vi.clearAllMocks();
    useGraphStore.setState({ updateNodeData: updated });
    const kinds = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
    const patch = docFromLines(['node lfo ctl.lfo', 'node filter audio.filter', 'wire lfo.value -> filter.cutoff']);
    useCoreRuntime.setState({ binding: { model: () => ({ kinds, patch, layout: docFromLines([]) }), session: { kinds, insides: new Map(), values: new Map() } } as never });
});
afterEach(() => {
    useGraphStore.setState(graph, true);
    useCoreRuntime.setState(runtime, true);
});

/** What the words do: the command's name, and what it sets. */
const say = (words: string) => {
    updated.mockClear();
    const action = dialSaid(words);
    void action?.run({} as never);
    return action && [action.title, ...(updated.mock.calls[0] ?? [])];
};

describe('a dial, by what is wanted', () => {
    it('is how much there is of a card that is called so', () => {
        there(card('synth', 'instrument.synth', 'Synth'), card('verb', 'audio.reverb', 'Reverb'));
        expect(say('more reverb')).toEqual(['Turn up mix of Reverb', 'verb', { mix: 0.4 }]);
        expect(say('a bit less reverb')).toEqual(['Turn down mix of Reverb', 'verb', { mix: 0.25 }]);
        expect(say('a lot more of it')).toBeUndefined();
    });

    it('is a level, with up or down behind the name', () => {
        there(card('synth', 'instrument.synth', 'Synth'), card('verb', 'audio.reverb', 'Reverb'));
        for (const words of ['reverb up', 'turn the reverb up', 'bring up the reverb']) expect(say(words), words).toEqual(['Turn up mix of Reverb', 'verb', { mix: 0.4 }]);
        expect(say('turn the synth down a bit')?.[0]).toBe('Turn down level of Synth');
        for (const words of ['octave up', 'key down', 'banjo up']) expect(say(words), words).toBeUndefined();
    });

    it('is the room of an instrument where no reverb is there', () => {
        there(card('synth', 'instrument.synth', 'Synth'));
        expect(say('more reverb')).toEqual(['Turn up room of Synth', 'synth', { room: 0.22 }]);
        expect(say('more delay')).toBeUndefined();
    });

    it('goes by the card that is named, else by the chosen one', () => {
        there(card('synth', 'instrument.synth', 'Synth'), card('drums', 'instrument.drums', 'Drums'));
        // Two could be meant.
        expect(say('brighter')).toBeUndefined();
        for (const words of ['make the drums a bit darker', 'a bit darker drums']) expect(say(words), words).toEqual(['Turn down tone of Drums', 'drums', { tone: -0.1 }]);
        expect(say('more release on synth')?.[0]).toBe('Turn up release of Synth');
        useGraphStore.setState({ selectedNodeIds: new Set(['synth']) });
        expect(say('make it brighter')).toEqual(['Turn up tone of Synth', 'synth', { tone: 0.2 }]);
    });

    it('goes by ratio where it is heard so, and stops at its end', () => {
        there(card('filter', 'audio.filter', 'Filter', { cutoff: 1000 }));
        expect(say('turn up the cutoff')).toEqual(['Turn up cutoff of Filter', 'filter', { cutoff: 1995.26 }]);
        there(card('filter', 'audio.filter', 'Filter', { cutoff: 20000 }));
        expect(say('brighter')).toEqual(['Turn up cutoff of Filter', 'filter', { cutoff: 20000 }]);
    });

    it('is the speaker for all that is heard, or the level of what is chosen', () => {
        there(card('synth', 'instrument.synth', 'Synth'), card('out', 'audio.out', 'Speaker'));
        const [louder] = [say('louder')!];
        expect(louder.slice(0, 2)).toEqual(['Turn up volume of Speaker', 'out']);
        expect((louder[2] as { volume: number }).volume).toBeGreaterThan(1);
        for (const words of ['turn it up', 'volume up', 'make it louder', 'everything louder', 'turn up the master volume']) expect(say(words), words).toEqual(louder);
        expect((say('turn it down a bit')![2] as { volume: number }).volume).toBeLessThan(1);
        useGraphStore.setState({ selectedNodeIds: new Set(['synth']) });
        expect(say('quieter')?.[0]).toBe('Turn down level of Synth');
        expect(say('everything quieter')?.[0]).toBe('Turn down volume of Speaker');
        expect(say('up')).toBeUndefined();
        // The card that is named is meant, whichever is chosen.
        there(card('synth', 'instrument.synth', 'Synth'), card('drums', 'instrument.drums', 'Drums'), card('out', 'audio.out', 'Speaker'));
        useGraphStore.setState({ selectedNodeIds: new Set(['synth']) });
        for (const words of ['drums louder', 'louder drums', 'make the drums louder']) expect(say(words)?.slice(0, 2), words).toEqual(['Turn up level of Drums', 'drums']);
        expect(say('drums a bit quieter')?.[0]).toBe('Turn down level of Drums');
        expect(say('trumpet louder')).toBeUndefined();
    });

    it('is left alone where a cable turns it, and what only chooses is no dial', () => {
        there(card('filter', 'audio.filter', 'Filter', { coreDriven: { cutoff: 'lfo.value' } }));
        expect(say('more cutoff')).toBeUndefined();
        expect(say('more mode')).toBeUndefined();
    });
});
