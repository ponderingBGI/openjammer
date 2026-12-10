/**
 * The low-latency guide on the browser engine: the checks come from this
 * page's audio, and nothing beeps or asks for the microphone until the person
 * presses Check again.
 */

import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const tests = vi.hoisted(() => ({
    getExternalAudioDevices: vi.fn(async () => [{ deviceId: 'a', label: 'MOTU M4', kind: 'audiooutput', isExternal: true, manufacturer: 'MOTU' }]),
    getLatencyInfo: vi.fn(() => ({ baseLatency: 3, outputLatency: 4, totalLatency: 7, sampleRate: 48000 })),
    requestMicrophonePermission: vi.fn(async () => true),
    testAudioContextCreation: vi.fn(async () => ({ success: true, message: 'ok' })),
    testAudioPlayback: vi.fn(async () => ({ success: true, message: 'ok' })),
}));
vi.mock('../../../utils/audioLatencyTests', async (actual) => ({ ...(await actual<typeof import('../../../utils/audioLatencyTests')>()), ...tests }));

import { LowLatencyGuide } from '../LowLatencyGuide/LowLatencyGuide';
import { useLowLatencyGuide } from '../../../store/guideStore';

afterEach(() => {
    const guide = renderHook(() => useLowLatencyGuide()).result.current;
    act(() => guide.close());
    cleanup();
    vi.clearAllMocks();
});

const pill = (label: string) => screen.getByText(label).closest('li')!.querySelector('[data-status]') as HTMLElement;

describe('the low-latency guide in the browser', () => {
    it('checks the interface and latency on opening, and neither beeps nor asks for the microphone', async () => {
        render(<LowLatencyGuide />);
        const guide = renderHook(() => useLowLatencyGuide()).result.current;
        act(() => guide.open());
        await waitFor(() => expect(pill('Latency').textContent).toBe('7.0 ms'));
        expect(pill('Latency').dataset.status).toBe('ok');
        expect(pill('Interface').textContent).toBe('MOTU M4');
        expect(pill('Sound').textContent).toBe('Not checked');
        expect(pill('Sound').dataset.status).toBe('idle');
        expect(tests.testAudioPlayback).not.toHaveBeenCalled();
        expect(tests.requestMicrophonePermission).not.toHaveBeenCalled();
    });

    it('asks for the microphone and plays the beep on Check again', async () => {
        render(<LowLatencyGuide />);
        const guide = renderHook(() => useLowLatencyGuide()).result.current;
        act(() => guide.open());
        await waitFor(() => expect(pill('Latency').textContent).toBe('7.0 ms'));
        fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
        await waitFor(() => expect(pill('Sound').textContent).toBe('Plays'));
        expect(tests.requestMicrophonePermission).toHaveBeenCalledTimes(1);
        expect(tests.testAudioPlayback).toHaveBeenCalledTimes(1);
        tests.testAudioPlayback.mockResolvedValueOnce({ success: false, message: 'blocked' });
        fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
        await waitFor(() => expect(pill('Sound').textContent).toBe('Does not play'));
        expect(pill('Sound').dataset.status).toBe('bad');
    });
});
