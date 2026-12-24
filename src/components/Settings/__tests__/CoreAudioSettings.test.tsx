import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CoreAudioSettings } from '../CoreAudioSettings';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { useCoreLive } from '../../../core/coreLiveStore';
import { _resetCoreAudioSettings, useCoreAudioSettings } from '../../../core/coreAudioSettings';
import { useAudioStore } from '../../../store/audioStore';
import type { CoreAudio } from '../../../core/coreLive';

const AUDIO = { device: 'Focusrite USB', rate: 48000, channels: 2, latencyMs: 40, muted: false } as CoreAudio;

function live(asked: string[], audio: CoreAudio = AUDIO): void {
    const session = {
        devices: async () => ({ outputs: [], inputs: [] }),
        changeAudio: async (what: string, value: string | number) => {
            asked.push(`${what} ${value}`);
            return { audio: { ...AUDIO, latencyMs: 5.3 }, input: null, answer: { ok: true, lines: [], reasons: [] } };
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

    it('stages nothing by itself, and a latency applied here is the choice of the player', async () => {
        const asked: string[] = [];
        live(asked);
        render(<CoreAudioSettings />);
        expect(screen.getByText('USB interface')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Apply/ })).toBeNull();
        fireEvent.click(screen.getByRole('checkbox', { name: /Low latency/ }));
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: /Apply/ }));
        });
        expect(asked).toEqual(['latency 5']);
        expect(useAudioStore.getState().lowLatencyUserSet).toBe(true);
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
        expect(asked).toEqual(['latency 5']);
    });

    it('has a volume where the one of the system does not reach, and asks only for the last place of a drag', async () => {
        const asked: number[] = [];
        let answer: () => void = () => undefined;
        const session = {
            devices: async () => ({ outputs: [], inputs: [] }),
            level: (level: number) => {
                asked.push(level);
                return new Promise((done) => {
                    answer = () => done({ audio: { ...AUDIO, direct: true, level }, answer: { ok: true, lines: [], reasons: [] } });
                });
            },
        };
        useCoreRuntime.setState({ status: 'live', binding: { session } as never });
        useCoreLive.setState({ audio: { ...AUDIO, level: 1 }, input: null, audioKnown: true });
        render(<CoreAudioSettings />);
        expect(screen.queryByRole('slider', { name: 'Volume' })).toBeNull();
        act(() => useCoreLive.setState({ audio: { ...AUDIO, direct: true, level: 0.42 } }));
        const slider = screen.getByRole('slider', { name: 'Volume' });
        expect(screen.getByText('42%')).toBeInTheDocument();
        for (const value of ['0.5', '0.6', '0.7']) fireEvent.change(slider, { target: { value } });
        expect(asked).toEqual([0.5]);
        expect(screen.getByText('70%')).toBeInTheDocument();
        await act(async () => answer());
        expect(screen.getByText('70%')).toBeInTheDocument();
        await act(async () => answer());
        expect(asked).toEqual([0.5, 0.7]);
        expect(useCoreLive.getState().audio?.level).toBe(0.7);
    });

    it('shows the latency asked for, not the longer one the card made of it', () => {
        live([], { ...AUDIO, device: 'Built-in Output', latencyMs: 16, askedMs: 5 });
        render(<CoreAudioSettings />);
        expect(screen.getByRole('checkbox', { name: /Low latency/ })).toBeChecked();
        expect(screen.queryByRole('button', { name: /Apply/ })).toBeNull();
    });

    it('keeps a rate the engine refused staged after it took the latency, so Apply can try again', async () => {
        const asked: string[] = [];
        const audio = { ...AUDIO, device: 'Built-in Output', askedMs: 40 };
        const session = {
            devices: async () => ({ outputs: [], inputs: [] }),
            request: async () => ({ ok: false, lines: [], reasons: [] }),
            changeAudio: async (what: string, value: string | number) => {
                asked.push(`${what} ${value}`);
                return what === 'latency'
                    ? { audio: { ...audio, latencyMs: 5.3, askedMs: 5 }, input: null, answer: { ok: true, lines: [], reasons: [] } }
                    : { audio: null, input: null, answer: { ok: false, gone: false, lines: [], reasons: ['audio rate waits while a transport plays'] } };
            },
        };
        useCoreRuntime.setState({ status: 'live', binding: { session } as never });
        useCoreLive.setState({ audio, input: null, audioKnown: true });
        render(<CoreAudioSettings />);
        fireEvent.click(screen.getByRole('checkbox', { name: /Low latency/ }));
        fireEvent.click(screen.getByRole('tab', { name: '96 kHz' }));
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: /Apply/ }));
        });
        expect(asked).toEqual(['latency 5', 'rate 96000']);
        expect(screen.getByRole('tab', { name: '96 kHz' })).toHaveAttribute('aria-selected', 'true');
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: /Apply/ }));
        });
        expect(asked).toEqual(['latency 5', 'rate 96000', 'rate 96000']);
    });

    it('names the computer\'s own choice once, where that is a device by itself', async () => {
        const device = (name: string, isDefault = false) => ({ name, isDefault, current: isDefault, channels: 2, rate: 48000, rates: [48000] });
        const outputs = [device('null'), device('System Default', true), device('M4 (USB)')];
        live([], { ...AUDIO, device: 'System Default' });
        useCoreRuntime.setState({ binding: { session: { devices: async () => ({ outputs, inputs: [] }) } } as never });
        render(<CoreAudioSettings />);
        await act(async () => { await Promise.resolve(); });
        const output = screen.getByRole('combobox', { name: 'Output device' });
        expect(output).toHaveTextContent('System Default');
        fireEvent.click(output);
        expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['System Default', expect.stringContaining('M4 (USB)'), expect.any(String)]);
    });

    it('says only that it plays elsewhere than the remembered output', () => {
        live([], { ...AUDIO, device: 'Built-in Output' });
        useCoreAudioSettings.setState({ remembered: { device: 'Focusrite USB' } });
        render(<CoreAudioSettings />);
        expect(screen.getByText('Playing on another output')).toBeInTheDocument();
        expect(screen.queryByText(/could not be opened/)).toBeNull();
    });

    it('lets a staged rate go when another output plays, and keeps it for the same one', () => {
        const audio = { ...AUDIO, device: 'Built-in Output', askedMs: 40 };
        live([], audio);
        render(<CoreAudioSettings />);
        fireEvent.click(screen.getByRole('tab', { name: '96 kHz' }));
        expect(screen.getByRole('button', { name: /Apply/ })).toBeInTheDocument();
        // The latency changes on the same output: the rate stays staged.
        act(() => useCoreLive.setState({ audio: { ...audio, askedMs: 20, latencyMs: 20 } }));
        expect(screen.getByRole('tab', { name: '96 kHz' })).toHaveAttribute('aria-selected', 'true');
        // Another output plays: what plays is shown, and nothing is staged.
        act(() => useCoreLive.setState({ audio: { ...audio, device: 'USB Speakers', rate: 44100, askedMs: 20, latencyMs: 20 } }));
        expect(screen.getByRole('tab', { name: '44.1 kHz' })).toHaveAttribute('aria-selected', 'true');
        expect(screen.queryByRole('button', { name: /Apply/ })).toBeNull();
    });
});
