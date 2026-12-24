/** "MIDI learn", ended and begun again. */

import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { Toaster } from 'sonner';
import { afterEach, expect, it, vi } from 'vitest';
import { useDevices } from '../../../midi/deviceStore';
import { endMidiLearn, midiLearn } from '../midiLearn';

vi.mock('../../../midi/devices', async (original) => ({ ...await original<object>(), playedPorts: () => ['a keyboard'] }));

const frames = (ms: number) => new Promise((done) => setTimeout(done, ms));

afterEach(() => {
    act(() => endMidiLearn());
    cleanup();
});

it('goes on when it is begun again before the message of the last time has left the screen', async () => {
    useDevices.setState({ access: 'on', library: [], here: [] });
    render(<Toaster />);
    await act(async () => { await midiLearn(); });
    await screen.findByText('Press a dial or a button, then move a control');
    await act(async () => {
        endMidiLearn();
        // The message is on its way out for some frames.
        await frames(80);
        await midiLearn();
        await frames(100);
    });
    await waitFor(() => expect(screen.getAllByText('Press a dial or a button, then move a control')).toHaveLength(1));
    expect(useDevices.getState().learning).toBe(true);
    act(() => endMidiLearn());
    await waitFor(() => expect(screen.queryByText('Press a dial or a button, then move a control')).toBeNull());
    expect(useDevices.getState().learning).toBe(false);
});
