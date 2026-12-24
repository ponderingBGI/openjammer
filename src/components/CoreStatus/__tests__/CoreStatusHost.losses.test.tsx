import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Toaster, toast } from 'sonner';
import { useCoreLive } from '../../../core/coreLiveStore';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { parseAudioLine } from '../../../core/coreLive';
import { CoreStatusHost } from '../CoreStatusHost';

const say = (losses: string) => act(() => useCoreLive.setState({ audio: parseAudioLine(`device="System Default" rate=48000 ${losses}`), audioKnown: true }));
const lost = (count: number, away: 'yes' | 'no', card = 'M4') => `losses=${count} away_ms=900 away=${away} last_ms=400 lost_at=1798065021767 lost="${card}"`;

describe('a card that goes away', () => {
    const warned = vi.spyOn(toast, 'warning').mockImplementation(() => 1);
    beforeEach(() => warned.mockClear());
    afterEach(() => act(() => useCoreLive.setState({ audio: null, audioKnown: false })));
    const titles = () => warned.mock.calls.map(([title]) => title);

    it('is said as it goes and as it comes back, in one toast', () => {
        say('losses=0 away_ms=0 away=no');
        render(<CoreStatusHost />);
        expect(titles()).toEqual([]);
        say(lost(1, 'yes'));
        say(lost(1, 'yes'));
        say(lost(1, 'no'));
        // Gone and back between two readings.
        say(lost(2, 'no'));
        expect(titles()).toEqual(['M4 is gone', 'M4 lost its connection for 0.4 s', 'M4 lost its connection for 0.4 s']);
        expect(warned.mock.calls.map(([, options]) => options?.id)).toEqual(['core-card-lost', 'core-card-lost', 'core-card-lost']);
        expect(warned.mock.calls[2]![1]!.description).toMatch(/^2 times so far, last at .*Check its cable\.$/);
    });

    it('is offered once it is back after another output was chosen, and only then', async () => {
        const { container } = render(<><Toaster /><CoreStatusHost /></>);
        say(lost(1, 'no', 'M4 (USB)'));
        expect(container.textContent).not.toContain('is back');
        say(`${lost(1, 'no', 'M4 (USB)')} back="M4 (USB)"`);
        const session = { changeAudio: vi.fn(async () => ({ audio: null, input: null, answer: { ok: false, reasons: ['A take is being recorded.'] } })), devices: async () => null, request: async () => ({ ok: true, lines: [] }) };
        act(() => useCoreRuntime.setState({ binding: { session, onNotice: () => () => undefined } as never }));
        const button = await screen.findByRole('button', { name: 'Play on M4 (USB)' });
        expect(session.changeAudio).not.toHaveBeenCalled();
        act(() => button.click());
        expect(session.changeAudio).toHaveBeenCalledWith('device', 'M4 (USB)');
        // Refused, it says why and can be pressed again.
        expect(await screen.findByText('A take is being recorded.')).toBeTruthy();
        await act(() => new Promise((done) => setTimeout(done, 400)));
        expect(screen.getByRole('button', { name: 'Play on M4 (USB)' })).toBeTruthy();
        // It goes with the card.
        say(lost(1, 'no', 'M4 (USB)'));
        await waitFor(() => expect(screen.queryByRole('button', { name: 'Play on M4 (USB)' })).toBeNull());
        act(() => useCoreRuntime.setState({ binding: null }));
    });

    it('says that an output it moved to is turned down, and has it at full with one press', async () => {
        vi.useFakeTimers();
        const plays = (device: string, rest: string) => act(() => useCoreLive.setState({ audio: parseAudioLine(`device="${device}" rate=48000 ${rest}`), audioKnown: true }));
        const session = { level: vi.fn(async (level: number) => ({ audio: parseAudioLine(`device="M4 (USB)" rate=48000 level=${level}`), answer: { ok: true, lines: [], reasons: [] } })) };
        useCoreRuntime.setState({ binding: { session, onNotice: () => () => undefined } as never });
        render(<><Toaster /><CoreStatusHost /></>);
        const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
        plays('System Default', 'level=1.00');
        await later(5000);
        plays('M4 (USB)', 'level=0.42 direct=yes');
        // A cable that loses it for a moment is no move, and it is still said.
        plays('M4 (USB) (away)', `level=0.42 ${lost(1, 'yes', 'M4 (USB)')}`);
        await later(1100);
        expect(screen.queryByText('M4 (USB) plays at 42%')).toBeNull();
        plays('M4 (USB)', `level=0.42 direct=yes ${lost(1, 'no', 'M4 (USB)')}`);
        await later(1100);
        expect(screen.getByText('M4 (USB) plays at 42%')).toBeTruthy();
        // Back on it before the other one was looked at is another move.
        plays('System Default', 'level=1.00');
        await later(1000);
        plays('M4 (USB)', 'level=0.41 direct=yes');
        await later(1100);
        plays('System Default', 'level=1.00');
        await later(1000);
        plays('M4 (USB)', 'level=0.41 direct=yes');
        await later(1100);
        expect(screen.getByText('M4 (USB) plays at 41%')).toBeTruthy();
        plays('M4 (USB) 3+4', 'level=0.42 direct=yes');
        await act(async () => screen.getByRole('button', { name: 'Full volume' }).click());
        expect(session.level.mock.calls).toEqual([[1]]);
        expect(useCoreLive.getState().audio?.level).toBe(1);
        // The system's output finds its level by itself.
        plays('System Default', 'level=0.42');
        await later(3000);
        plays('System Default', 'level=1.00');
        await later(5000);
        expect(screen.queryByText(/System Default plays at/)).toBeNull();
        useCoreRuntime.setState({ binding: null });
        vi.useRealTimers();
    });

    it('is not said again to a page that comes later', () => {
        render(<CoreStatusHost />);
        say(lost(3, 'no'));
        expect(titles()).toEqual([]);
        say(lost(4, 'no', 'System Default'));
        expect(titles()).toEqual(['Sound output stopped for 0.4 s']);
    });
});
