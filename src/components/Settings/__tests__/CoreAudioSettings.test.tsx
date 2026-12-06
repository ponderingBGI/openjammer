import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CoreAudioSettings } from '../CoreAudioSettings';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { useCoreLive } from '../../../core/coreLiveStore';
import { _resetCoreAudioSettings } from '../../../core/coreAudioSettings';
import { useAudioStore } from '../../../store/audioStore';
import type { CoreAudio } from '../../../core/coreLive';

const AUDIO = { device: 'Focusrite USB', rate: 48000, channels: 2, latencyMs: 40, muted: false } as CoreAudio;

function live(asked: string[], audio: CoreAudio = AUDIO): void {
    const session = {
        devices: async () => ({ outputs: [], inputs: [] }),
        changeAudio: async (what: string, value: string | number) => {
            asked.push(`${what} ${value}`);
            return { audio: { ...AUDIO, latencyMs: 10.7 }, input: null, answer: { ok: true, lines: [], reasons: [] } };
        },
    };
    useCoreRuntime.setState({ status: 'live', binding: { session } as never });
    useCoreLive.setState({ audio, input: null, audioKnown: true });
}

describe('the Audio tab on the core', () => {
    afterEach(() => {
        useCoreRuntime.setState({ status: 'idle', binding: null });
        useCoreLive.setState({ audio: null, audioKnown: false });
        useAudioStore.setState({ lowLatencyUserSet: false });
        _resetCoreAudioSettings();
    });

    it('stages Low latency for a USB interface, and Apply asks the engine for 10 ms', async () => {
        const asked: string[] = [];
        live(asked);
        render(<CoreAudioSettings />);
        expect(screen.getByText('USB interface')).toBeInTheDocument();
        // Proposed, not applied: the card reopens only when the player says so.
        expect(asked).toEqual([]);
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: /Apply/ }));
        });
        expect(asked).toEqual(['latency 10']);
    });

    it('keeps a toggle the player made staged until Apply', async () => {
        const asked: string[] = [];
        live(asked, { ...AUDIO, device: 'Built-in Output' });
        render(<CoreAudioSettings />);
        expect(screen.queryByRole('button', { name: /Apply/ })).toBeNull();
        fireEvent.click(screen.getByRole('checkbox', { name: /Low latency/ }));
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: /Apply/ }));
        });
        expect(asked).toEqual(['latency 10']);
    });
});
