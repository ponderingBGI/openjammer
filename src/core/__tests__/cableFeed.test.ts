import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CableReading } from '../../components/Canvas/cableSignal';
import type { Connection, GraphNode } from '../../engine/types';
import { cableFeed, readCable, readNotes, readPeak } from '../cableFeed';
import { useCoreRuntime } from '../coreRuntime';
import { CoreValueHub } from '../coreValues';
import { CORE_KIND_KEY } from '../nodeKeys';
import { docFromLines, type Kind } from '../protocol';
import shipped from './fixtures/kinds';

const kinds = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));

/** The hub on a session that only remembers what is watched. */
function running() {
    const values = new Map<string, string>();
    const watched = new Set<string>();
    let hear: (ref: string) => void = () => {};
    const session = {
        kinds, values,
        patch: docFromLines(['node osc audio.sine', 'node saw audio.saw', 'node mix audio.mix', 'wire osc.audio -> mix.a', 'wire saw.audio -> mix.b', 'wire mix.audio -> g.in']),
        on: (_: string, listener: (ref: string) => void) => { hear = listener; return () => {}; },
        watch: async (ref: string) => { watched.add(ref); return { ok: true }; },
        unwatch: async (ref: string) => { watched.delete(ref); return { ok: true }; },
    };
    const hub = new CoreValueHub(session as unknown as ConstructorParameters<typeof CoreValueHub>[0], (flush) => flush());
    useCoreRuntime.setState({ hub, binding: { session } as never });
    return { watched, say: (ref: string, said: string) => { values.set(ref, said); hear(ref); } };
}

const node = (id: string, kind: string): [string, GraphNode] => [id, { id, data: { [CORE_KIND_KEY]: kind } } as unknown as GraphNode];
const wire = (source: string, sourcePort: string, target: string, targetPort: string): [string, Connection] => [
    `${target}.${targetPort}`,
    { id: `${target}.${targetPort}`, sourceNodeId: source, sourcePortId: sourcePort, targetNodeId: target, targetPortId: targetPort, type: 'audio' },
];

afterEach(() => useCoreRuntime.setState({ hub: null, binding: null }));

describe('what the output behind a cable says', () => {
    it('reads sound, notes and numbers as what they are', () => {
        expect(readCable({ flow: 'stream', type: 'audio' }, '0.5 99 0 -99')).toEqual({ carries: 'sound', peak: 0.5, wave: [1, 0, -1] });
        expect(readCable({ flow: 'stream', type: 'audio' }, '0')).toEqual({ carries: 'sound', peak: 0, wave: [] });
        expect(readPeak('0.5 99 0 -99')).toBe(0.5);
        expect(readPeak('0')).toBe(0);
        expect(readPeak('bad')).toBe(0);
        expect(readCable({ flow: 'event', type: 'note' }, '7 60 64 +67:80 +64:127')).toEqual({ carries: 'notes', count: 7, held: 2 });
        expect(readNotes('7 60 64 +67:0 +64:127')).toEqual({ count: 7, held: [60, 64], began: [{ key: 67, velocity: 0 }, { key: 64, velocity: 1 }] });
        expect(readCable({ flow: 'value', type: 'number' }, '0.25')).toEqual({ carries: 'value', value: '0.25' });
    });

    it('is watched while the cable is there, and hears the engine', () => {
        const engine = running();
        const feed = cableFeed(new Map([node('osc', 'audio.sine')]), new Map(), { sourceNodeId: 'osc', sourcePortId: 'audio' })!;
        const heard = vi.fn<(reading: CableReading) => void>();
        const off = feed.subscribe(heard);
        expect(engine.watched).toEqual(new Set(['osc.audio']));
        engine.say('osc.audio', '0.5 99');
        expect(heard).toHaveBeenLastCalledWith({ carries: 'sound', peak: 0.5, wave: [1] });
        off();
        expect(engine.watched.size).toBe(0);
    });

    it('is the wire outside for a cable from a group\'s Inputs panel, however deep', () => {
        running();
        const nodes = new Map([node('osc', 'audio.sine')]);
        const wires = new Map([wire('osc', 'audio', 'g', 'in'), wire('g/:inputs', 'in', 'g/h', 'deep')]);
        const outside = cableFeed(nodes, wires, { sourceNodeId: 'osc', sourcePortId: 'audio' });
        expect(cableFeed(nodes, wires, { sourceNodeId: 'g/h/:inputs', sourcePortId: 'deep' })).toBe(outside);
        expect(cableFeed(nodes, wires, { sourceNodeId: 'g/:inputs', sourcePortId: 'unwired' })).toBeNull();
    });

    it('is the sum where two cables add up in the input of a group', () => {
        const engine = running();
        const nodes = new Map([node('osc', 'audio.sine'), node('saw', 'audio.saw')]);
        const wires = new Map([wire('osc', 'audio', 'g', 'in'), ['mix.b', wire('saw', 'audio', 'g', 'in')[1]] as [string, Connection]]);
        cableFeed(nodes, wires, { sourceNodeId: 'g/:inputs', sourcePortId: 'in' })!.subscribe(() => {});
        expect(engine.watched).toEqual(new Set(['mix.audio']));
    });

    it('is nothing without an engine, or for an output the engine does not know', () => {
        const from = { sourceNodeId: 'osc', sourcePortId: 'audio' };
        expect(cableFeed(new Map([node('osc', 'audio.sine')]), new Map(), from)).toBeNull();
        running();
        expect(cableFeed(new Map([node('osc', 'not.here')]), new Map(), from)).toBeNull();
    });
});
