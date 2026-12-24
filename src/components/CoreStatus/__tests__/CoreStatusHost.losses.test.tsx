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

    it('is not said again to a page that comes later', () => {
        render(<CoreStatusHost />);
        say(lost(3, 'no'));
        expect(titles()).toEqual([]);
        say(lost(4, 'no', 'System Default'));
        expect(titles()).toEqual(['Sound output stopped for 0.4 s']);
    });
});
