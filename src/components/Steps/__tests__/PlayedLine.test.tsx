/** Every take is a press away, and says what it is. */

import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { usePlayed, type Played } from '../../../song/played';
import { useUiViewStore } from '../../../store/uiViewStore';
import { PlayedLine } from '../PlayedLine';

afterEach(() => { cleanup(); usePlayed.setState({ takes: [], bring: async () => false }); });

const take = (more: Partial<Played>): Played => ({ at: Date.now(), node: 'keys', on: 'synth', name: 'Synth', startTick: 0, ticksPerMs: 1.92, ms: 4000, notes: [0, 1, 2].map((i) => ({ tick: i * 960, durTick: 400, pitch: 60 + i, vel: 90 })), ...more });

it('has a take back with a press, and shows the timeline it is in', async () => {
    const bring = vi.fn(async () => true);
    const one = take({});
    usePlayed.setState({ takes: [one, take({ at: one.at + 1, name: 'Mic', on: 'mic', notes: [], sound: { rate: 48_000, lead: 0, samples: 9, peaks: [0.1, 0.4] } })], bring });
    useUiViewStore.getState().setDockOpen(false);
    render(<PlayedLine />);
    expect(screen.getAllByRole('button')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: /^Get back Synth, .*, 4 s$/ }));
    await waitFor(() => expect(useUiViewStore.getState().dockOpen).toBe(true));
    expect(bring).toHaveBeenCalledWith(one);
});

it('is not there where nothing was played', () => {
    const { container } = render(<PlayedLine />);
    expect(container.innerHTML).toBe('');
});
