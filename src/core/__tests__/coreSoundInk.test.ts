/** What a microphone hears is in the ink on the beat it was sung on, and goes from there into the song. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptySong } from '../../song/emptySong';
import { keepPhrase, phraseWindow, useInk } from '../../song/ink';
import { setSongTransportDriver, useArrangementStore } from '../../store/arrangementStore';
import { useAskStore } from '../../store/askStore';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { useCoreLive } from '../coreLiveStore';
import { readWav } from '../coreSamples';
import type { CoreSession } from '../CoreSession';
import { attachSoundInk, SongClock } from '../coreSoundInk';
import { timebase } from '../../song/time';
import { docFromLines } from '../protocol';

const inPage = vi.hoisted(() => vi.fn(() => false));
vi.mock('../coreSwitch', async (actual) => ({ ...(await actual<typeof import('../coreSwitch')>()), inWebCore: inPage }));

const RATE = 48000;
/** The engine is this far ahead of the ear, and the voice this late on its way in. */
const AHEAD = 1920;
const LATE = AHEAD + 0.01 * RATE;

const line = (state: string, position: number, frame: number, more = 'loop=off') => `beat ${state} position=${position} bar=1 beat=1 bpm=120 meter=4/4 ${more} count=0 map=none frame=${frame}`;

/** An engine whose microphone hears `sound`, and whose transport says `said` when it gets there. */
function engine(sound: Float32Array, said: Array<[number, string]> = [], cables: string[] = []) {
    let heard: ((node: string, rest: string) => void) | undefined;
    let at = 0;
    const session = {
        status: 'live',
        patch: docFromLines(['node beat ctl.transport', 'node mic audio.in', ...cables]),
        time: async () => ({ heard: at, made: at + AHEAD, rate: RATE }),
        tap: async (_ref: string, since?: number) => {
            if (since === undefined) return { frame: 0, rate: RATE, channels: 1, samples: new Float32Array() };
            at = Math.min(sound.length, since + 2400);
            // The samples come a little before the transport says where it is.
            const samples = sound.slice(since, at);
            queueMicrotask(() => { while (said.length && said[0]![0] <= at) heard?.('beat', said.shift()![1]); });
            return { frame: since, rate: RATE, channels: 1, samples };
        },
        on: (_event: string, listener: (node: string, rest: string) => void) => { heard = listener; return () => {}; },
    } as unknown as CoreSession;
    return { session, done: async () => { while (at < sound.length) await new Promise((resolve) => setTimeout(resolve, 2)); await new Promise((resolve) => setTimeout(resolve, 10)); } };
}
const sing = (seconds: number, ...parts: Array<[number, number]>) => {
    const sound = new Float32Array(seconds * RATE);
    for (const [from, to] of parts) for (let i = Math.round(from * RATE); i < to * RATE; i++) sound[i] = 0.3 * Math.sin(i / 20);
    return sound;
};

let detach = () => {};
beforeEach(() => {
    useInk.getState().clear();
    useArrangementStore.getState().setArrangement({ ...emptySong(), tempoBpm: 120 });
    useCoreLive.setState({ input: { device: 'Mic', rate: RATE, channels: 1, latencyMs: 10, taken: 0, dropped: 0 } });
});
afterEach(() => {
    detach();
    setSongTransportDriver(null);
    useArrangementStore.setState({ isRecording: false, punchEnabled: false, armedTrackIds: [], recordStartTick: null });
    useGraphStore.setState({ connections: new Map() });
    inPage.mockReturnValue(false);
    useCoreLive.setState({ input: null });
});
const seconds = (take: { seconds: number } | undefined) => Math.round((take?.seconds ?? 0) * 10) / 10;

describe('what is not sung to the song', () => {
    const phrases = async (cables: string[], talk: object | null) => {
        useInk.getState().clear();
        useAskStore.setState({ talk: talk as never });
        const { session, done } = engine(sing(3, [0.5, 1.5]), [], cables);
        detach = attachSoundInk(session, 1);
        // One that is off is not even listened to.
        await (cables[0]?.startsWith('set') ? new Promise((resolve) => { setTimeout(resolve, 60); }) : done());
        useAskStore.setState({ talk: null });
        const { phrases, aside } = useInk.getState();
        return phrases.length + aside.length;
    };
    it('is what is said to the assistant in a page, or to its card, and what a microphone hears that is off', async () => {
        inPage.mockReturnValue(true);
        expect(await phrases([], { muted: false })).toBe(0);
        detach();
        inPage.mockReturnValue(false);
        expect(await phrases(['node card audio.talkback', 'wire mic.audio -> card.in'], { muted: false })).toBe(0);
        detach();
        // The engine keeps the voice back itself: what still comes is something else that is plugged in.
        expect(await phrases([], { muted: false })).toBe(1);
        detach();
        expect(await phrases(['set mic.mute 1'], null)).toBe(0);
        detach();
        // Less than half is on, for the engine too.
        expect(await phrases(['set mic.mute 0.25'], null)).toBe(1);
        detach();
        expect(await phrases([], { muted: true })).toBe(1);
    });
});

describe('where the song is at a frame', () => {
    it('goes on from what the transport said last, through its loop', () => {
        const clock = new SongClock();
        clock.hear(line('stopped', 4, 1000));
        clock.hear(line('playing', 4, 48_000, 'loop=4-8'));
        expect(clock.at(1500, RATE)).toBeNull();
        expect(clock.at(48_000 + 24_000, RATE)).toBeCloseTo(5);
        expect(clock.at(48_000 + 4.5 * 24_000, RATE)).toBeCloseTo(4.5);
        // It said that it plays a moment after it began to.
        clock.hear(line('stopped', 6, 200_000));
        clock.hear(line('playing', 6.1, 302_400));
        expect(clock.at(301_200, RATE)).toBeCloseTo(6.05);
        expect(clock.at(299_000, RATE)).toBeNull();
    });
});

describe('what a microphone hears', () => {
    it('is put aside while the song stands, as long as the sound, and is ink at the playhead once it is fetched', async () => {
        const { session, done } = engine(sing(7, [1, 2.5]));
        detach = attachSoundInk(session, 0);
        await done();
        expect(useInk.getState().phrases).toEqual([]);
        useInk.getState().fetch(0);
        expect(useInk.getState().aside).toEqual([]);
        const [phrase] = useInk.getState().phrases;
        expect(phrase).toMatchObject({ node: 'mic', along: false, startTick: 0, take: { over: true } });
        expect(seconds(phrase!.take)).toBe(1.9);
        expect(phraseWindow(phrase!, undefined, timebase({ ppq: 960, tempoBpm: 120 }))).toMatchObject({ from: 0, to: Math.round(phrase!.take!.seconds * 1920) });
    });

    it('is no ink while the microphone only feeds a tuner', async () => {
        const inks = async (...cables: string[]) => {
            useInk.getState().clear();
            const { session, done } = engine(sing(4, [1, 2]), [], ['node tuner audio.tuner', 'node out audio.out', ...cables]);
            detach = attachSoundInk(session, 0);
            // Nothing asks the microphone when it is only measured.
            await Promise.race([done(), new Promise((resolve) => setTimeout(resolve, 300))]);
            detach();
            return useInk.getState().aside.length;
        };
        expect(await inks('wire mic.audio -> tuner.audio')).toBe(0);
        expect(await inks('wire mic.audio -> tuner.audio', 'wire mic.audio -> out.audio')).toBe(1);
        expect(await inks()).toBe(1);
    });

    it('is one take where two microphones hear one input: of the one chosen last, else of the newer one', async () => {
        const heardBy = async (...more: string[]) => {
            useInk.getState().clear();
            const { session, done } = engine(sing(4, [1, 2]), [], more);
            detach = attachSoundInk(session, 0);
            await done();
            detach();
            return useInk.getState().aside.map(({ node }) => node);
        };
        expect(await heardBy('node second audio.in')).toEqual(['second']);
        expect(await heardBy('node second audio.in mute=1')).toContain('mic');
        expect((await heardBy('node second audio.in channel=2')).sort()).toEqual(['mic', 'second']);
        useGraphStore.setState({ selectedNodeIds: new Set(['mic']) });
        expect(await heardBy('node second audio.in')).toEqual(['mic']);
        useGraphStore.setState({ selectedNodeIds: new Set() });
    });

    it('is on the beat it was sung on while the song plays', async () => {
        // The song begins at frame 24000; the voice comes in on beat 3 as the singer hears it.
        const from = 24_000 + 3 * 24_000 + LATE;
        const { session, done } = engine(sing(7, [from / RATE, from / RATE + 1]), [[0, line('stopped', 0, 0)], [24_000, line('playing', 0, 24_000)], [90_000, line('playing', 2.75, 90_000)]]);
        detach = attachSoundInk(session, 0);
        await done();
        const [phrase] = useInk.getState().phrases;
        expect(phrase!.along).toBe(true);
        // It begins two ms before the first sound.
        expect(Math.abs(phrase!.startTick - 3 * 960)).toBeLessThan(6);
    });

    it('leaves nothing between what Play kept and what is sung on with the song', async () => {
        const { session, done } = engine(sing(7, [1, 5]), [[0, line('stopped', 0, 0)], [120_000, line('playing', 0, 120_000)]]);
        // Play keeps what there is, and the song begins half a second later.
        const { tap } = session;
        session.tap = (ref, since) => {
            if (since === 96_000) useInk.getState().aside[0]!.take!.stop();
            return tap(ref, since);
        };
        detach = attachSoundInk(session, 0);
        await done();
        const { phrases, aside } = useInk.getState();
        // The little that was sung until the song began is in the lead of what was sung to it.
        expect([aside, phrases].map((all) => all.map(({ along, startTick }) => [along, startTick]))).toEqual([[[false, 0]], [[true, 0]]]);
    });

    it('puts a voice that comes in before the first beat where it was sung, with what came before in its lead', async () => {
        // It breathes in 0.2 s before the song begins at two seconds, and says so 50 ms after.
        const begins = 2 * RATE;
        useArrangementStore.setState({ isRecording: true });
        const { session, done } = engine(sing(6, [(begins + LATE) / RATE - 0.2, 5]), [[0, line('counting', 0, 0)], [begins + 2400, line('playing', 0, begins)]]);
        detach = attachSoundInk(session, 0);
        await done();
        const [phrase, ...more] = useInk.getState().phrases.filter(({ wiped }) => !wiped);
        expect(more).toEqual([]);
        expect(phrase).toMatchObject({ along: true, startTick: 0 });
        const { at, lead } = phrase!.take!;
        expect(Math.abs(at + lead - (begins + LATE))).toBeLessThan(3);
    });

    it('is cut where a punched take begins and ends', async () => {
        const song = useArrangementStore.getState().arrangement!;
        useArrangementStore.getState().setArrangement({ ...song, locations: [{ id: 'p', name: 'Punch', kind: 'punch', startTick: 3 * 960, endTick: 6 * 960 }] });
        useArrangementStore.setState({ isRecording: true, punchEnabled: true });
        const { session, done } = engine(sing(7, [0.6, 6]), [[0, line('playing', 0, 0)]]);
        detach = attachSoundInk(session, 0);
        await done();
        const { phrases } = useInk.getState();
        expect(phrases.map(({ startTick }) => startTick)).toEqual([expect.any(Number), 3 * 960, 6 * 960]);
        expect(phrases[1]!.take!.seconds).toBeCloseTo(1.5, 3);
    });

    it('is a whole take in a page, from the first beat to the stop, however quiet it is', async () => {
        inPage.mockReturnValue(true);
        const from = Math.round(2 * RATE + AHEAD + 0.01 * RATE);
        useGraphStore.setState({ connections: new Map([['w', { id: 'w', sourceNodeId: 'mic', sourcePortId: 'audio', targetNodeId: 'out', targetPortId: 'audio', type: 'audio', track: 'voice' }]]) as never });
        useArrangementStore.setState({ isRecording: true, armedTrackIds: ['voice'], recordStartTick: 0 });
        const { session, done } = engine(sing(7, [4, 4.03]), [[0, line('counting', 0, 0)], [2 * RATE + 2400, line('playing', 0, 2 * RATE)], [6 * RATE, line('stopped', 0, 6 * RATE)]]);
        detach = attachSoundInk(session, 0);
        await done();
        const [phrase, ...more] = useInk.getState().phrases;
        expect(more).toEqual([]);
        expect(phrase).toMatchObject({ along: true, startTick: 0, take: { over: true } });
        expect(Math.abs(phrase!.take!.at + phrase!.take!.lead - from)).toBeLessThan(3);
        expect(phrase!.take!.seconds).toBeCloseTo(4, 0);
    });

    it('begins again with each pass of a loop, without a gap', async () => {
        const said: Array<[number, string]> = [[0, line('playing', 0, 0, 'loop=0-4')], [96_000, line('playing', 0, 96_000, 'loop=0-4')], [192_000, line('playing', 0, 192_000, 'loop=0-4')]];
        const { session, done } = engine(sing(7, [0.6, 6]), said);
        detach = attachSoundInk(session, 0);
        await done();
        const { phrases } = useInk.getState();
        expect(phrases.map((phrase) => Math.round(phrase.startTick / 10))).toEqual([expect.any(Number), 0, 0]);
        const [, second, third] = phrases.map((phrase) => phrase.take!);
        expect(second!.at + second!.frames).toBe(third!.at + third!.lead);
        expect(second!.seconds).toBeCloseTo(2, 2);
    });

    it('rings on after the song stops, as the same phrase', async () => {
        const { session, done } = engine(sing(7, [0.6, 3]), [[0, line('playing', 0, 0)], [100_000, line('stopped', 0, 100_000)]]);
        detach = attachSoundInk(session, 0);
        await done();
        expect(useInk.getState().phrases.map((phrase) => seconds(phrase.take))).toEqual([2.8]);
    });

    it('is one take until Stop, whatever pauses are in it', async () => {
        const { session, done } = engine(sing(12, [1, 2], [7, 8]), [[0, line('playing', 0, 0)], [400_000, line('stopped', 0, 400_000)]]);
        detach = attachSoundInk(session, 0);
        await done();
        expect(useInk.getState().phrases.map((phrase) => seconds(phrase.take))).toEqual([7.4]);
    });

    it('is not what somebody says after Stop', async () => {
        const { session, done } = engine(sing(9, [1, 8]), [[0, line('playing', 0, 0)], [144_000, line('stopped', 0, 144_000)]]);
        detach = attachSoundInk(session, 0);
        await done();
        const { phrases, aside } = useInk.getState();
        expect(seconds(phrases[0]!.take)).toBeCloseTo(3.5, 0);
        expect([phrases.length, aside.length]).toEqual([1, 1]);
    });

    /** The song takes the sounds that are kept, and a click is heard or not. */
    const taking = (files: File[], beatHeard = false) => {
        setSongTransportDriver({
            play: vi.fn(), pause: vi.fn(), seek: vi.fn(), loop: vi.fn(), lacks: () => '', beatHeard: () => beatHeard,
            bringSound: async (what) => {
                if (!('file' in what)) return 'no file';
                files.push(what.file);
                const wav = readWav(new Uint8Array(await what.file.arrayBuffer()));
                if (typeof wav === 'string') return wav;
                return { id: 'src:audio:sung', kind: 'audio', name: what.name!, assetId: 'sung', frames: wav.frames, sampleRate: wav.rate, channels: wav.channels };
            },
        });
    };
    const lane = { keys: 'mic', instrument: 'mic', also: [], name: 'Mic' };

    it('goes into the song with a press, on the lane of the microphone, from its first sound on', async () => {
        const files: File[] = [];
        taking(files, true);
        const { session, done } = engine(sing(7, [2, 3.5]));
        detach = attachSoundInk(session, 0);
        await done();
        useInk.getState().fetch(0);
        const [phrase] = useInk.getState().phrases;
        // A second press while it is on its way does nothing.
        void keepPhrase(phrase!, lane);
        void keepPhrase(useInk.getState().phrases[0]!, lane);
        await vi.waitFor(() => expect(useInk.getState().phrases[0]).toMatchObject({ kept: true, keeping: false }));
        expect(files.map((file) => file.name)).toEqual(['Mic.wav']);
        const { tracks } = useArrangementStore.getState().arrangement!;
        const track = tracks.find((item) => item.ref === 'mic')!;
        const { lead, frames } = phrase!.take!;
        expect(track).toMatchObject({ name: 'Mic', clips: [{ sourceId: 'src:audio:sung', startTick: 0, sourceStart: lead }] });
        expect(track.clips[0]!.lengthTick).toBe(Math.round(((frames - lead) / RATE) * 1920));
        // Sung while the song stood still, it is as long as it was, whatever the song's tempo.
        expect(Object.values(useArrangementStore.getState().arrangement!.sources!)).toMatchObject([{ id: 'src:audio:sung' }]);
        expect(useArrangementStore.getState().arrangement!.sources!['src:audio:sung']).not.toHaveProperty('naturalBpm');
        useHistoryStore.getState().undo();
        expect(useArrangementStore.getState().arrangement!.tracks.some((item) => item.ref === 'mic')).toBe(false);
    });

    it.each([[true, 120], [false, undefined]])('sung to the rolling song with a click (%p), it goes along with the tempo from then on', async (click, bpm) => {
        taking([], click);
        const { session, done } = engine(sing(7, [2, 3.5]), [[0, line('playing', 0, 0)], [172_800, line('stopped', 0, 172_800)]]);
        detach = attachSoundInk(session, 0);
        await done();
        // Another tempo before it is kept is not the one it was sung to, and stays the song's.
        useArrangementStore.getState().apply({ kind: 'setTempo', tempoBpm: 90 });
        void keepPhrase(useInk.getState().phrases[0]!, lane);
        await vi.waitFor(() => expect(useInk.getState().phrases[0]).toMatchObject({ kept: true, keeping: false }));
        const { sources, tempoBpm } = useArrangementStore.getState().arrangement!;
        expect(tempoBpm).toBe(90);
        expect(sources!['src:audio:sung']).toMatchObject({ kind: 'audio' });
        expect((sources!['src:audio:sung'] as { naturalBpm?: number }).naturalBpm).toBe(bpm);
    });
});
