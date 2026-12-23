import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useCoreLive } from '../../../core/coreLiveStore';
import { parseAudioLine } from '../../../core/coreLive';
import { CoreAudioChip } from '../CoreAudioChip';

const card = (underruns: number) => parseAudioLine(`device="Default ALSA Output (currently PipeWire Media Server)" rate=48000 channels=2 underruns=${underruns} silent=480`);

afterEach(() => act(() => useCoreLive.setState({ audio: null, audioKnown: false })));

describe('CoreAudioChip', () => {
    it('says nothing while all is well', () => {
        act(() => useCoreLive.setState({ audio: card(0), audioKnown: true }));
        render(<CoreAudioChip />);
        expect(screen.queryByTestId('core-audio')).toBeNull();
    });

    it('counts what went wrong, names the card only in its sentence, and opens Audio health', () => {
        act(() => useCoreLive.setState({ audio: card(3), audioKnown: true }));
        render(<CoreAudioChip />);
        const chip = screen.getByRole('button', { name: /PipeWire Media Server.*3 dropouts/ });
        expect(chip.textContent).toBe('3 dropouts');
        const opened = vi.fn();
        window.addEventListener('openjammer:toggle-audio-health', opened);
        fireEvent.click(chip);
        window.removeEventListener('openjammer:toggle-audio-health', opened);
        expect(opened).toHaveBeenCalledTimes(1);
    });

    it('says when there is no sound card', () => {
        act(() => useCoreLive.setState({ audio: null, audioKnown: true }));
        render(<CoreAudioChip />);
        expect(screen.getByRole('button').textContent).toBe('No sound card');
    });
});
