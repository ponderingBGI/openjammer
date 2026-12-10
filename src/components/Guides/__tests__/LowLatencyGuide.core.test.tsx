/**
 * The low-latency guide on the core (O3): on opening, the interfaces and the
 * latency come from the engine (`devices`, `audio`), and no AudioContext of
 * the page is made.
 */

import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LowLatencyGuide } from '../LowLatencyGuide/LowLatencyGuide';
import { useLowLatencyGuide } from '../../../store/guideStore';
import { renderHook } from '@testing-library/react';
import { CORE_AUDIO, connectAsPage, diagnosticEngine } from '../../../core/__tests__/diagnosticEngine';
import { _resetCoreModeForTests } from '../../../core/coreSwitch';
import { useCoreRuntime } from '../../../core/coreRuntime';

beforeEach(() => _resetCoreModeForTests(true));
afterEach(() => {
    const guide = renderHook(() => useLowLatencyGuide()).result.current;
    act(() => {
        guide.reset();
        guide.close();
    });
    cleanup();
    _resetCoreModeForTests(undefined);
    useCoreRuntime.setState({ binding: null, status: 'idle' });
    vi.unstubAllGlobals();
});

describe('the low-latency guide on the core', () => {
    it('reads the interface and the latency from the engine', async () => {
        const made = vi.fn();
        vi.stubGlobal('AudioContext', made);
        const engine = diagnosticEngine();
        const base = engine.reply!;
        engine.reply = (line) => {
            if (line === 'devices') return ['output "Scarlett 2i2 USB" default=no current=yes channels=2 rate=48000 rates=48000'];
            if (line === 'audio') return [`audio ${CORE_AUDIO}`];
            return base(line);
        };
        const session = await connectAsPage(engine);
        render(<LowLatencyGuide />);
        const guide = renderHook(() => useLowLatencyGuide()).result.current;
        act(() => guide.open());
        // Output, Input and Total: the engine's lead, the input's share and their sum.
        await waitFor(() => expect(screen.getByText('Input')).toBeTruthy());
        const labels = [...document.querySelectorAll('.guide-latency-label')].map((e) => e.textContent);
        expect(labels).toEqual(['Output', 'Input', 'Total']);
        const values = [...document.querySelectorAll('.guide-latency-value')].map((e) => e.textContent);
        expect(values[0]).toMatch(/^10(\.0)?\s?ms$/);
        const now = renderHook(() => useLowLatencyGuide()).result.current;
        expect(now.isStepCompleted('interface-detection')).toBe(true);
        expect(now.getStepState('interface-detection')?.data).toMatchObject({ devices: [{ label: 'Scarlett 2i2 USB' }] });
        expect(made).not.toHaveBeenCalled();
        session.close();
    });

    it('looks again once the engine answers, when opened before it did', async () => {
        const engine = diagnosticEngine();
        const base = engine.reply!;
        engine.reply = (line) => {
            if (line === 'devices') return ['output "Scarlett 2i2 USB" default=no current=yes channels=2 rate=48000 rates=48000'];
            return base(line);
        };
        // Opened while the page is not yet connected.
        render(<LowLatencyGuide />);
        const guide = renderHook(() => useLowLatencyGuide()).result.current;
        act(() => guide.open());
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(document.querySelector('.guide-latency-display')).toBeNull();
        const session = await act(async () => connectAsPage(engine));
        await waitFor(() => expect(document.querySelectorAll('.guide-latency-label')).toHaveLength(3));
        expect(renderHook(() => useLowLatencyGuide()).result.current.isStepCompleted('interface-detection')).toBe(true);
        session.close();
    });

    it('says what the audio check does on the core: no beep', async () => {
        const session = await connectAsPage(diagnosticEngine());
        render(<LowLatencyGuide />);
        const guide = renderHook(() => useLowLatencyGuide()).result.current;
        act(() => guide.open());
        await waitFor(() => expect(screen.getByText('Checks that the engine plays on a sound card.')).toBeTruthy());
        expect(document.body.textContent).not.toMatch(/beep/);
        session.close();
    });
});
