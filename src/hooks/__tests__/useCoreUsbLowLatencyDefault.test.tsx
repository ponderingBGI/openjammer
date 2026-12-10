/**
 * A4 on the core: a USB interface defaults the engine to Low latency, as the
 * old engine did, only as a default and only while nothing sounds.
 */

import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { shouldDefaultToLowLatency, useCoreUsbLowLatencyDefault } from '../useCoreUsbLowLatencyDefault';
import { parseAudioLine, type CoreAudio } from '../../core/coreLive';
import { useAudioStore } from '../../store/audioStore';
import { useCoreLive } from '../../core/coreLiveStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { _resetCoreModeForTests } from '../../core/coreSwitch';
import { ENGINE_LATENCY_MS, LOW_LATENCY_MS, _resetCoreAudioSettings, nextChoice, useCoreAudioSettings } from '../../core/coreAudioSettings';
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
    _resetCoreModeForTests(true);
    useAudioStore.setState({ lowLatencyUserSet: false });
});
afterEach(() => {
    cleanup();
    _resetCoreModeForTests(undefined);
    _resetCoreAudioSettings();
    useCoreRuntime.setState({ binding: null, status: 'idle' });
    useCoreLive.setState({ audio: null, audioKnown: false });
});

describe('the USB low-latency default on the core', () => {
    it('is only a default, taken while nothing is heard', () => {
        const quiet40 = at('latency_ms=40.0 asked_ms=40.0');
        const none = new Set<string>();
        expect(shouldDefaultToLowLatency(quiet40, false, null, none)).toBe(true);
        expect(shouldDefaultToLowLatency(quiet40, true, null, none)).toBe(false);
        expect(shouldDefaultToLowLatency(quiet40, false, { latencyMs: 20 }, none)).toBe(false);
        expect(shouldDefaultToLowLatency(quiet40, false, null, new Set(['Scarlett 2i2 USB']))).toBe(false);
        expect(shouldDefaultToLowLatency(at('latency_ms=40.0 asked_ms=40.0 sounding=yes'), false, null, none)).toBe(false);
        expect(shouldDefaultToLowLatency(at('latency_ms=40.0 asked_ms=40.0 rolling=1'), false, null, none)).toBe(false);
        expect(shouldDefaultToLowLatency(at('latency_ms=40.0 asked_ms=40.0 recording=1'), false, null, none)).toBe(false);
        expect(shouldDefaultToLowLatency(at('latency_ms=10.0 asked_ms=10.0'), false, null, none)).toBe(false);
        expect(shouldDefaultToLowLatency(at('device="Built-in Speakers" latency_ms=40.0 asked_ms=40.0'), false, null, none)).toBe(false);
        expect(shouldDefaultToLowLatency(null, false, null, none)).toBe(false);
    });

    it('keeps an opt-out across launches: Low latency off and Balanced is a choice', () => {
        // This launch the player turned Low latency off and applied Balanced
        // (40 ms, the engine's default); the desktop app remembers the choice.
        const remembered = nextChoice(nextChoice({ device: 'Scarlett 2i2 USB' }, 'latency', LOW_LATENCY_MS), 'latency', ENGINE_LATENCY_MS);
        // Next launch: nothing chosen this session, nothing tried yet.
        expect(shouldDefaultToLowLatency(at('latency_ms=40.0 asked_ms=40.0'), false, remembered, new Set())).toBe(false);
    });

    it('asks the engine for Low latency once for a USB interface', async () => {
        const engine = diagnosticEngine();
        const session = await connectAsPage(engine);
        useCoreLive.setState({ audio: at('latency_ms=40.0 asked_ms=40.0'), audioKnown: true });
        const hook = renderHook(() => useCoreUsbLowLatencyDefault());
        await waitFor(() => expect(engine.heard.map((h) => h.line)).toContain('audio latency 10'));
        useCoreLive.setState({ audio: at('latency_ms=40.0 asked_ms=40.0 played=1') });
        hook.rerender();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(engine.heard.filter((h) => h.line.startsWith('audio latency')).length).toBe(1);
        session.close();
    });

    it('waits while another audio change is still being remembered', async () => {
        const engine = diagnosticEngine();
        const session = await connectAsPage(engine);
        // The player just chose this USB output; its choice is still being written.
        useCoreAudioSettings.setState({ changing: 'device' });
        useCoreLive.setState({ audio: at('latency_ms=40.0 asked_ms=40.0'), audioKnown: true });
        renderHook(() => useCoreUsbLowLatencyDefault());
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(engine.heard.map((h) => h.line)).not.toContain('audio latency 10');
        // Once it is written, the default follows.
        act(() => useCoreAudioSettings.setState({ changing: null }));
        await waitFor(() => expect(engine.heard.map((h) => h.line)).toContain('audio latency 10'));
        session.close();
    });
});
