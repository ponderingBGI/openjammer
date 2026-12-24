import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useGraphStore } from '../../store/graphStore';
import type { GraphNode } from '../../engine/types';
import type { CoreSession } from '../CoreSession';
import { hear, setPageSound, speakerLevel, stopHearing, useHearing } from '../audition';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const session = {} as CoreSession;

class Param {
    value = 0;
    cancelScheduledValues() {}
    setTargetAtTime(value: number) { this.value = value; }
}
class Gain {
    gain = new Param();
    constructor(_: unknown, { gain }: { gain: number }) { this.gain.value = gain; gains.push(this); }
    connect = (to: unknown) => to;
    disconnect() {}
}
class Source {
    onended: (() => void) | null = null;
    start = vi.fn();
    stop = vi.fn();
    connect = (to: unknown) => to;
    constructor() { sources.push(this); }
}
class Decoder {
    decodeAudioData = async (bytes: ArrayBuffer) => {
        if (new Uint8Array(bytes)[0] === 0) throw new Error('no sound');
        return { duration: 2 };
    };
}
let gains: Gain[] = [];
let sources: Source[] = [];
const speaker = (data: object) => useGraphStore.setState({ nodes: new Map([['out', { id: 'out', type: 'speaker', data } as unknown as GraphNode]]) });

beforeEach(() => {
    gains = [];
    sources = [];
    vi.stubGlobal('GainNode', Gain);
    vi.stubGlobal('AudioBufferSourceNode', Source);
    vi.stubGlobal('OfflineAudioContext', Decoder);
    setPageSound({ context: { state: 'running', currentTime: 0, sampleRate: 48_000, destination: {} } as unknown as AudioContext, bytes: async (hash) => Uint8Array.of(hash === A || hash === B ? 1 : 0) });
});
afterEach(() => {
    setPageSound(null);
    vi.unstubAllGlobals();
    useGraphStore.setState({ nodes: new Map() });
});

describe('hearing a kept sound', () => {
    it('is as loud as the speaker, follows it, and is silent when that is muted', async () => {
        speaker({ volume: 0.5 });
        expect(await hear(session, A)).toBe(true);
        expect(sources[0]!.start).toHaveBeenCalled();
        expect(gains[0]!.gain.value).toBe(0.5);
        speaker({ volume: 0.8 });
        expect(gains[0]!.gain.value).toBe(0.8);
        speaker({ volume: 0.8, isMuted: true });
        expect(speakerLevel()).toBe(0);
        stopHearing();
        speaker({ volume: 1 });
        expect(gains[0]!.gain.value).toBe(0);
    });

    it('plays one at a time, and only the last one asked for', async () => {
        const first = hear(session, A);
        await Promise.all([first, hear(session, B)]);
        expect(sources).toHaveLength(1);
        expect(useHearing.getState().hash).toBe(B);
        sources[0]!.onended!();
        expect(useHearing.getState().hash).toBeNull();
    });

    it('says so when it cannot be played', async () => {
        expect(await hear(session, 'c'.repeat(64))).toBe(false);
        expect(useHearing.getState().hash).toBeNull();
        expect(sources).toHaveLength(0);
    });
});
