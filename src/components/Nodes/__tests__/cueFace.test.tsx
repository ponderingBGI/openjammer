/** The Headphones card: silent and saying so until it has an output, which it takes by itself only when that is called headphones. */

import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CuePanel from '../faces/audio.cue';
import { closePatch, shown, showPatch } from '../../../core/__tests__/corePatch';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { useCoreLive } from '../../../core/coreLiveStore';
import { _resetCoreAudioSettings, useCoreAudioSettings } from '../../../core/coreAudioSettings';
import type { CoreSession } from '../../../core/CoreSession';
import type { CoreDevice } from '../../../core/coreLive';

const where = vi.hoisted(() => ({ page: false }));

vi.mock('../../../core/coreSwitch', async (actual) => ({
    ...(await actual<typeof import('../../../core/coreSwitch')>()),
    inWebCore: () => where.page,
}));

const output = (name: string, current = false): CoreDevice => ({ name, isDefault: false, current, channels: 2, rate: 48000, rates: [48000] });
const AUDIO = { device: 'M4', rate: 48000, channels: 2, period: 256, ahead: 1920, latencyMs: 40, askedMs: 40, played: 0, underruns: 0, silent: 0, longest: 0, heldMs: 0, muted: false, direct: false, sounding: null, recording: 0, rolling: 0 };

function open(...outputs: CoreDevice[]): string[] {
    const asked: string[] = [];
    const session = {
        devices: async () => ({ outputs, inputs: [] }),
        route: async (node: string, name: string | null) => {
            asked.push(`${node} ${name}`);
            return { ok: true, reasons: [], lines: [{ head: 'audio', rest: 'device="M4" rate=48000' }, { head: 'route', rest: `${node} device="${name}" state=playing` }] };
        },
    } as unknown as CoreSession;
    showPatch(['node cue audio.cue']);
    useCoreRuntime.setState({ binding: { session } as never, status: 'live' });
    useCoreAudioSettings.setState({ outputs });
    render(<CuePanel node={shown('cue')} />);
    return asked;
}

describe('the headphones card', () => {
    beforeEach(() => {
        where.page = false;
        useCoreLive.setState({ audio: AUDIO, audioKnown: true, routes: {} });
    });
    afterEach(() => {
        closePatch();
        useCoreRuntime.setState({ binding: null, status: 'idle' });
        useCoreLive.setState({ audio: null, audioKnown: false, routes: {} });
        _resetCoreAudioSettings();
    });

    it('takes the one output that is called headphones', async () => {
        const asked = open(output('M4', true), output('USB Headphones'));
        await waitFor(() => expect(asked).toEqual(['cue USB Headphones']));
        await waitFor(() => expect(screen.queryByText('Silent')).toBeNull());
    });

    it('takes no other by itself, for the room may be on it, and says that it is silent', async () => {
        const asked = open(output('M4', true), output('M4 3+4'));
        await act(async () => { await Promise.resolve(); });
        expect(asked).toEqual([]);
        expect(screen.getByText('Silent')).toBeTruthy();
    });

    it('says that it is silent on the output the room plays on, and when it is unplugged', () => {
        open(output('M4', true));
        const at = (state: 'main' | 'away') => act(() => useCoreLive.setState({ routes: { cue: { device: 'M4', state } } as never }));
        at('main');
        expect(screen.getByText('Silent')).toBeTruthy();
        at('away');
        expect(screen.getByText('Unplugged')).toBeTruthy();
    });

    it('has nothing to choose in a page', () => {
        where.page = true;
        open(output('M4', true));
        expect(screen.queryByRole('combobox')).toBeNull();
    });
});
