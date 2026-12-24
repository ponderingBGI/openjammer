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

    it('says a card that went away before its dropouts', () => {
        const lost = (more: string) => parseAudioLine(`device="System Default" rate=48000 underruns=2 silent=480 ${more} last_ms=400 lost_at=1798065021767 lost="M4"`);
        act(() => useCoreLive.setState({ audio: lost('losses=3 away_ms=1300 away=no'), audioKnown: true }));
        render(<CoreAudioChip />);
        const chip = screen.getByRole('button', { name: /M4 went away 3 times/ });
        expect(chip.textContent).toBe('M4 was gone 3 times');
        act(() => useCoreLive.setState({ audio: lost('losses=4 away_ms=1300 away=yes') }));
        expect(chip.textContent).toBe('M4 is gone');
    });

    it("names the computer's own job that ran at the last gap", () => {
        const audio = parseAudioLine('device="M4 (USB)" rate=48000 underruns=3 silent=480 losses=0 job="snapper-cleanup.timer" job_gaps=2 job_at=1798116404886');
        act(() => useCoreLive.setState({ audio, audioKnown: true }));
        render(<CoreAudioChip />);
        expect(screen.getByRole('button', { name: /The last 2 gaps came while snapper-cleanup ran on this computer/ }).textContent).toBe('3 dropouts');
    });

    it('says when there is no sound card', () => {
        act(() => useCoreLive.setState({ audio: null, audioKnown: true }));
        render(<CoreAudioChip />);
        expect(screen.getByRole('button').textContent).toBe('No sound card');
        act(() => useCoreLive.setState({ audio: parseAudioLine('device="No sound card" rate=48000 underruns=0 silent=0') }));
        expect(screen.getByRole('button', { name: /heard as soon as one is plugged in/ }).textContent).toBe('No sound card');
    });
});
