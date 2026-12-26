/**
 * The latency finds itself: every card begins at Low latency while nothing
 * sounds, goes longer when it keeps dropping out, and a choice is never touched.
 */

import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Drops, beginsAt, mayShorten, useCoreLatency } from '../useCoreLatency';
import { parseAudioLine, type CoreAudio } from '../../core/coreLive';
import { useCoreLive } from '../../core/coreLiveStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { _resetCoreAudioSettings, rememberFound, useCoreAudioSettings } from '../../core/coreAudioSettings';
import type { DesktopBridge } from '../../core/desktopBridge';
import { CORE_AUDIO, connectAsPage, diagnosticEngine } from '../../core/__tests__/diagnosticEngine';

const at = (changes: string): CoreAudio => {
    let line = CORE_AUDIO;
    for (const pair of changes.split(' ').filter(Boolean)) {
        const [key] = pair.split('=');
        line = line.replace(new RegExp(`${key}=\\S+`), pair);
    }
    return parseAudioLine(line)!;
};

beforeEach(() => {
    localStorage.clear();
});
afterEach(() => {
    cleanup();
    _resetCoreAudioSettings();
    useCoreRuntime.setState({ binding: null, status: 'idle' });
    useCoreLive.setState({ audio: null, audioKnown: false });
});

const QUIET = 'latency_ms=40.0 asked_ms=40.0';
const latencies = (engine: ReturnType<typeof diagnosticEngine>) =>
    engine.heard.map((h) => h.line).filter((line) => line.startsWith('audio latency'));
const settled = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 30)));

describe('a card opened again at a shorter latency', () => {
    it('waits until nothing is heard, recorded or rolling', () => {
        expect(mayShorten(at(QUIET), 10)).toBe(true);
        expect(mayShorten(at(`${QUIET} sounding=yes`), 10)).toBe(false);
        expect(mayShorten(at(`${QUIET} rolling=1`), 10)).toBe(false);
        expect(mayShorten(at(`${QUIET} rolling=1`), 10, 30_000)).toBe(true);
        expect(mayShorten(at(`${QUIET} recording=1`), 10)).toBe(false);
        expect(mayShorten(at('latency_ms=10.7 asked_ms=10.0'), 10)).toBe(false);
    });
});

describe('a card that drops out', () => {
    const low = (underruns: number) => at(`latency_ms=10.7 asked_ms=10.0 underruns=${underruns}`);

    it('goes one step longer after three drops close together, and not for one', () => {
        const drops = new Drops();
        // What it dropped before it was watched is not counted.
        expect(drops.next(low(4), 0)).toBeNull();
        expect(drops.next(low(5), 11_000)).toBeNull();
        expect(drops.next(low(5), 12_000)).toBeNull();
        expect(drops.next(low(9), 13_000)).toBeNull();
        expect(drops.next(low(10), 14_000)).toBe(20);
    });

    it('does not count what drops while a set is loaded', () => {
        const drops = new Drops();
        for (const n of [0, 1, 2, 3, 4]) expect(drops.next(low(n), n * 1000)).toBeNull();
        expect(drops.next(low(5), 6000)).toBeNull();
        expect(drops.next(low(6), 7000)).toBeNull();
        expect(drops.next(low(7), 8000)).toBe(20);
    });

    it('forgets drops far apart, and what another latency dropped', () => {
        const drops = new Drops();
        drops.next(low(0), 0);
        for (let n = 1; n < 8; n++) expect(drops.next(low(n), n * 15_000)).toBeNull();
        drops.next(at('latency_ms=20.0 asked_ms=20.0 underruns=7'), 200_000);
        expect(drops.next(at('latency_ms=20.0 asked_ms=20.0 underruns=8'), 201_000)).toBeNull();
    });

    it('goes a little longer at the second drop on a card played directly, however far apart', () => {
        const direct = (asked: string, drops: number) => at(`latency_ms=1.3 asked_ms=${asked} underruns=${drops}`);
        const drops = new Drops();
        const next = (audio: CoreAudio, now: number) => drops.next({ ...audio, direct: true }, now);
        expect(next(direct('1.3', 0), 0)).toBeNull();
        expect(next(direct('1.3', 1), 60_000)).toBeNull();
        expect(next(direct('1.3', 2), 300_000)).toBe(2);
        expect(next(direct('2.0', 3), 301_000)).toBeNull();
        expect(next(direct('2.0', 4), 400_000)).toBeNull();
        expect(next(direct('2.0', 5), 1_100_000)).toBeNull();
    });

    it('goes no longer than the engine starts with', () => {
        const drops = new Drops();
        const said = [0, 1, 2, 3].map((n) => drops.next(at(`${QUIET} underruns=${n}`), n * 6000));
        expect(said).toEqual([null, null, null, null]);
    });
});

describe('the latency that finds itself', () => {
    it('asks for Low latency once, for a card of any name', async () => {
        const engine = diagnosticEngine();
        const session = await connectAsPage(engine);
        useCoreLive.setState({ audio: at(`device="PipeWire" ${QUIET}`), audioKnown: true });
        renderHook(() => useCoreLatency());
        await waitFor(() => expect(latencies(engine)).toEqual(['audio latency 5']));
        act(() => useCoreLive.setState({ audio: at(`device="PipeWire" ${QUIET} played=1`) }));
        await settled();
        expect(latencies(engine)).toEqual(['audio latency 5']);
        session.close();
    });

    it('asks again of an engine that was started anew', async () => {
        const engine = diagnosticEngine();
        const session = await connectAsPage(engine);
        useCoreLive.setState({ audio: at(QUIET), audioKnown: true });
        renderHook(() => useCoreLatency());
        await waitFor(() => expect(latencies(engine)).toHaveLength(1));
        act(() => useCoreRuntime.setState({ status: 'retrying' }));
        act(() => useCoreRuntime.setState({ status: 'live' }));
        act(() => useCoreLive.setState({ audio: at(`${QUIET} played=1`) }));
        await waitFor(() => expect(latencies(engine)).toHaveLength(2));
        session.close();
    });

    it('is where the next engine of the desktop app starts, and no choice of the player’s', async () => {
        const invoke = vi.fn((command: string) => Promise.resolve(command === 'core_audio_choice' ? { device: 'M4' } : undefined));
        await rememberFound(10, { invoke, listen: () => Promise.resolve(() => undefined) } as unknown as DesktopBridge);
        expect(invoke).toHaveBeenLastCalledWith('core_audio_remember', { choice: { device: 'M4', foundMs: 10 } });
        expect(useCoreAudioSettings.getState().remembered?.latencyMs).toBeUndefined();
    });

    it('goes longer when the sound drops out, and begins there the next time', async () => {
        const engine = diagnosticEngine();
        const session = await connectAsPage(engine);
        const playing = (underruns: number) => at(`latency_ms=5.3 asked_ms=5.0 sounding=yes underruns=${underruns}`);
        const device = playing(0).device;
        useCoreLive.setState({ audio: playing(0), audioKnown: true });
        renderHook(() => useCoreLatency());
        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000);
        for (const n of [1, 2, 3]) act(() => useCoreLive.setState({ audio: playing(n) }));
        clock.mockRestore();
        await waitFor(() => expect(latencies(engine)).toEqual(['audio latency 10']));
        expect(beginsAt(device)).toBe(10);
        // A while later the shortest is tried again.
        expect(beginsAt(device, false, Date.now() + 11 * 60_000)).toBe(5);
        session.close();
    });

    it('tries the shortest less and less often on a card that fails at it', () => {
        const [now, minutes] = [Date.now(), 60_000];
        const key = 'M4';
        localStorage.setItem('oj-latency-found-4', JSON.stringify({ M4: { ms: 10, at: now, times: 2 } }));
        expect(beginsAt(key, false, now + 39 * minutes)).toBe(10);
        expect(beginsAt(key, false, now + 41 * minutes)).toBe(5);
        localStorage.setItem('oj-latency-found-4', JSON.stringify({ M4: { ms: 10, at: now, times: 9 } }));
        expect(beginsAt(key, false, now + 23 * 60 * minutes)).toBe(10);
        expect(beginsAt(key, false, now + 25 * 60 * minutes)).toBe(5);
    });

    it('brings back a card whose latency was chosen in an earlier version', async () => {
        const engine = diagnosticEngine();
        const session = await connectAsPage(engine);
        useCoreAudioSettings.setState({ remembered: { latencyMs: 40 } });
        useCoreLive.setState({ audio: at(QUIET), audioKnown: true });
        renderHook(() => useCoreLatency());
        await waitFor(() => expect(latencies(engine)).toEqual(['audio latency 5']));
        session.close();
    });

    it('begins a card that is played directly at two turns, and goes longer from there', async () => {
        const engine = diagnosticEngine();
        const session = await connectAsPage(engine);
        useCoreLive.setState({ audio: { ...at(QUIET), direct: true }, audioKnown: true });
        renderHook(() => useCoreLatency());
        await waitFor(() => expect(latencies(engine)).toEqual(['audio latency 1.3']));
        session.close();
        const drops = new Drops();
        const short = (underruns: number) => at(`latency_ms=1.3 asked_ms=1.3 underruns=${underruns}`);
        expect([0, 1, 2, 3].map((n) => drops.next(short(n), n * 6000)).at(-1)).toBe(2);
    });

    it('waits while another audio change is still being remembered', async () => {
        const engine = diagnosticEngine();
        const session = await connectAsPage(engine);
        useCoreAudioSettings.setState({ changing: 'device' });
        useCoreLive.setState({ audio: at(QUIET), audioKnown: true });
        renderHook(() => useCoreLatency());
        await settled();
        expect(latencies(engine)).toEqual([]);
        act(() => useCoreAudioSettings.setState({ changing: null }));
        await waitFor(() => expect(latencies(engine)).toEqual(['audio latency 5']));
        session.close();
    });
});
