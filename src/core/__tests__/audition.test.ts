import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useGraphStore } from '../../store/graphStore';
import type { GraphNode } from '../../engine/types';
import type { CoreSession } from '../CoreSession';
import { hear, hearFile, heardOf, hearFrom, setPageSound, speakerLevel, stopHearing, useHearing } from '../audition';
import { fetchBlob } from '../coreSamples';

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
        return { sampleRate: 1, numberOfChannels: 1, getChannelData: () => new Float32Array(2) };
    };
}
class Buffer {
    duration: number;
    copyToChannel() {}
    constructor({ length, sampleRate }: { length: number; sampleRate: number }) { this.duration = length / sampleRate; }
}
let gains: Gain[] = [];
let sources: Source[] = [];
const speaker = (data: object) => useGraphStore.setState({ nodes: new Map([['out', { id: 'out', type: 'speaker', data } as unknown as GraphNode]]) });

beforeEach(() => {
    gains = [];
    sources = [];
    vi.stubGlobal('GainNode', Gain);
    vi.stubGlobal('AudioBufferSourceNode', Source);
    // What reads a file here is not in a test: the browser is asked.
    vi.stubGlobal('OfflineAudioContext', Decoder);
    vi.stubGlobal('AudioBuffer', Buffer);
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
        expect(useHearing.getState().id).toBe(B);
        sources[0]!.onended!();
        expect(useHearing.getState().id).toBeNull();
    });

    it('says so when it cannot be played', async () => {
        expect(await hear(session, 'c'.repeat(64))).toBe(false);
        expect(useHearing.getState().id).toBeNull();
        expect(sources).toHaveLength(0);
    });

    it('starts where it is asked to, and goes on from another place', async () => {
        await hear(session, A, 0.5);
        expect(sources[0]!.start).toHaveBeenCalledWith(0, 1);
        expect(heardOf()).toBe(0.5);
        hearFrom(0.25);
        expect(sources[0]!.stop).toHaveBeenCalled();
        expect(sources[1]!.start).toHaveBeenCalledWith(0, 0.5);
        expect(heardOf()).toBe(0.25);
        expect(useHearing.getState().id).toBe(A);
    });
});

describe('hearing a file', () => {
    const kick = async () => new File([Uint8Array.of(1)], 'kick.wav');

    it('reads a short one once, and streams a song', async () => {
        const read = vi.fn(kick);
        expect(await hearFile('f/kick.wav', true, read)).toBe(true);
        expect(await hearFile('f/kick.wav', true, read)).toBe(true);
        expect(read).toHaveBeenCalledTimes(1);

        class Song {
            onloadedmetadata = () => undefined;
            currentTime = 0;
            duration = 200;
            play = vi.fn(async () => undefined);
            pause = vi.fn();
            removeAttribute() {}
        }
        const song = new Song();
        vi.stubGlobal('Audio', function () {
            setTimeout(() => song.onloadedmetadata());
            return song;
        });
        vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:song');
        vi.stubGlobal('MediaElementAudioSourceNode', class { connect = (to: unknown) => to; });
        expect(await hearFile('f/song.flac', false, kick, 0.5)).toBe(true);
        expect(song.currentTime).toBe(100);
        expect(heardOf()).toBe(0.5);
        vi.useFakeTimers();
        stopHearing();
        vi.runAllTimers();
        vi.useRealTimers();
        expect(song.pause).toHaveBeenCalled();
    });

    it('reads a song whole when the system plays none of its kind', async () => {
        vi.stubGlobal('Audio', function () {
            const song = { onerror: () => undefined };
            setTimeout(() => song.onerror());
            return song;
        });
        vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:song');
        vi.stubGlobal('fetch', async () => new Response(Uint8Array.of(1)));
        expect(await hearFile('f/song.opus', false, kick, 0.5)).toBe(true);
        expect(sources[0]!.start).toHaveBeenCalledWith(0, 1);
    });

    it('says why it was not had, and only that it is no sound', async () => {
        const why = new Error('Not allowed');
        expect(await hearFile('f/a.wav', true, () => Promise.reject(why)).catch((error: unknown) => error)).toBe(why);
        expect(useHearing.getState().id).toBeNull();
        expect(await hearFile('f/b.wav', true, async () => new File([Uint8Array.of(0)], 'b.wav'))).toBe(false);
    });

    it('reads a file the page keeps from the page: the thread that makes the sound is not asked', async () => {
        const request = vi.fn();
        const session = { request } as unknown as CoreSession;
        const bytes = new Uint8Array([1, 2, 3]);
        setPageSound({ context: {} as AudioContext, bytes: async (hash) => (hash === 'here' ? bytes : null) });
        expect(await fetchBlob(session, 'here')).toBe(bytes);
        expect(await fetchBlob(session, 'gone')).toBeNull();
        expect(request).not.toHaveBeenCalled();
        setPageSound(null);
        request.mockResolvedValue({ ok: false, lines: [], reasons: [] });
        await fetchBlob(session, 'here');
        expect(request).toHaveBeenCalledWith('fetch here');
    });
});
