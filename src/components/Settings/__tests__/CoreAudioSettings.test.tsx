import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SettingsPanel } from '../SettingsPanel';
import { useSettingsPanel } from '../settingsOpen';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { useCoreLive } from '../../../core/coreLiveStore';
import { _resetCoreAudioSettings, useCoreAudioSettings } from '../../../core/coreAudioSettings';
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

describe('the sound settings on the core', () => {
    beforeEach(() => useSettingsPanel.getState().show('sound'));
    afterEach(() => {
        cleanup();
        useSettingsPanel.getState().close();
        useCoreRuntime.setState({ status: 'idle', binding: null });
        useCoreLive.setState({ audio: null, audioKnown: false });
        _resetCoreAudioSettings();
    });

    it('has no choice of a latency, and changes the rate the moment one is picked', async () => {
        const asked: string[] = [];
        live(asked);
        render(<SettingsPanel />);
        expect(screen.getByText('USB interface')).toBeInTheDocument();
        expect(screen.queryByRole('checkbox', { name: /latency/i })).toBeNull();
        await act(async () => {
            fireEvent.click(screen.getByRole('tab', { name: '96 kHz' }));
        });
        expect(asked).toEqual(['rate 96000']);
    });

    it('has a volume where the engine has one, and asks only for the last place of a drag', async () => {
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
        useCoreLive.setState({ audio: AUDIO, input: null, audioKnown: true });
        render(<SettingsPanel />);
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

    it('names the computer\'s own choice once, where that is a device by itself', async () => {
        const device = (name: string, isDefault = false) => ({ name, isDefault, current: isDefault, channels: 2, rate: 48000, rates: [48000] });
        const outputs = [device('null'), device('System Default', true), device('M4 (USB)')];
        live([], { ...AUDIO, device: 'System Default' });
        useCoreRuntime.setState({ binding: { session: { devices: async () => ({ outputs, inputs: [] }) } } as never });
        render(<SettingsPanel />);
        await act(async () => { await Promise.resolve(); });
        const output = screen.getByRole('combobox', { name: 'Output' });
        expect(output).toHaveTextContent('System Default');
        fireEvent.click(output);
        expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['System Default', expect.stringContaining('M4 (USB)'), expect.any(String)]);
    });

    it('says only that it plays elsewhere than the remembered output', () => {
        live([], { ...AUDIO, device: 'Built-in Output' });
        useCoreAudioSettings.setState({ remembered: { device: 'Focusrite USB' } });
        render(<SettingsPanel />);
        expect(screen.getByText('Playing on another output')).toBeInTheDocument();
        expect(screen.queryByText(/could not be opened/)).toBeNull();
    });
});
