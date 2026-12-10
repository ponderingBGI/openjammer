import { getHintState } from '@openjammer/oj-ui';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Arrangement } from '../../../song/types';
import { useArrangementStore } from '../../../store/arrangementStore';
import { useHistoryStore } from '../../../store/historyStore';
import { MixerDrawer } from '../MixerDrawer';
import { registerTimelineLevelWriter, setTimelineLevelSource } from '../timelineSignalLevels';
import { attachCoreMixerLevels } from '../../../core/coreMixer';
import { useCoreRuntime } from '../../../core/coreRuntime';
import type { CoreSession } from '../../../core/CoreSession';
import type { CoreValueHub } from '../../../core/coreValues';
import { docFromLines } from '../../../core/protocol';
import { meterScale } from '../../Shell/masterSignal';

/** What a control says on hover, through the one hint system: its hint, then its explain words. */
function hoverHint(element: Element): string {
    fireEvent.pointerEnter(element, { pointerType: 'mouse' });
    const target = getHintState().target;
    return [target?.hint, target?.explain].filter(Boolean).join(' ');
}

vi.mock('../../../audio/executor', () => ({
    getExecutor: () => ({ subscribeSignalLevels: () => () => {} }),
}));

const arrangement: Arrangement = {
    name: 'Mixer', tempoBpm: 120, ppq: 960,
    graph: { nodes: [], connections: [] },
    tracks: [{ id: 'track-1', ref: 'track-1', name: 'Track 1', clips: [] }],
};

describe('TL-12 mixer gesture history', () => {
    beforeEach(() => {
        useArrangementStore.getState().setArrangement(arrangement);
        useHistoryStore.getState().clear();
        HTMLElement.prototype.setPointerCapture = vi.fn();
    });

    it('applies a typed pan value through the real inline editor', () => {
        render(<MixerDrawer />);
        fireEvent.click(screen.getByLabelText('Track 1 pan'));
        const editor = screen.getByRole('spinbutton', { name: 'Edit value' });
        fireEvent.change(editor, { target: { value: '0.4' } });
        fireEvent.keyDown(editor, { key: 'Enter' });
        expect(useArrangementStore.getState().arrangement!.tracks[0]!.pan).toBe(0.4);
        expect(useHistoryStore.getState().cursor).toBe(1);
    });

    it('owns pan pointer commit once, suppresses the post-drag editor, and still accepts later typing', () => {
        render(<MixerDrawer />);
        const pan = screen.getByLabelText('Track 1 pan');
        act(() => {
            fireEvent.pointerDown(pan, { pointerId: 4, clientY: 100 });
            fireEvent.pointerMove(pan, { pointerId: 4, clientY: 60 });
            fireEvent.pointerUp(pan, { pointerId: 4, clientY: 60 });
        });
        expect(useHistoryStore.getState().cursor).toBe(1);
        fireEvent.click(pan);
        expect(screen.queryByRole('spinbutton', { name: 'Edit value' })).not.toBeInTheDocument();
        fireEvent.click(screen.getByLabelText('Track 1 pan'));
        const editor = screen.getByRole('spinbutton', { name: 'Edit value' });
        fireEvent.change(editor, { target: { value: '-0.3' } });
        fireEvent.keyDown(editor, { key: 'Enter' });
        expect(useArrangementStore.getState().arrangement!.tracks[0]!.pan).toBe(-0.3);
        expect(useHistoryStore.getState().cursor).toBe(2);
    });
});

describe('the mixer on the core: levels from the engine, mute and solo', () => {
    const two: Arrangement = {
        name: 'Mixer', tempoBpm: 120, ppq: 960,
        graph: { nodes: [], connections: [] },
        tracks: [
            { id: 'lead', ref: 'lead-voice', name: 'Lead', clips: [] },
            { id: 'drums', ref: 'drums', name: 'Drums', clips: [] },
        ],
    };
    let deliver: ((levels: ReadonlyMap<string, number>) => void) | null = null;
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

    beforeEach(() => {
        useArrangementStore.getState().setArrangement(two);
        useHistoryStore.getState().clear();
        setTimelineLevelSource((give) => {
            deliver = give;
            return () => { deliver = null; };
        });
    });
    afterEach(() => {
        setTimelineLevelSource(null);
        useArrangementStore.setState({ isPlaying: false });
    });

    it('draws each strip\'s meter from the levels the engine gives, on the master meter\'s scale, red at full scale', async () => {
        useArrangementStore.setState({ isPlaying: true });
        const { container } = render(<MixerDrawer />);
        expect(deliver).not.toBeNull();
        act(() => deliver!(new Map([['lead-voice', 0.5], ['drums', 1.2], ['__master__', 1.2]])));
        await act(frame);
        const [lead, drums, master] = [...container.querySelectorAll<HTMLElement>('.mixer-meter')];
        expect((lead!.firstElementChild as HTMLElement).style.transform).toBe(`scaleY(${meterScale(0.5)})`);
        expect(lead!.classList.contains('is-clipping')).toBe(false);
        expect(drums!.classList.contains('is-clipping')).toBe(true);
        expect(master!.classList.contains('is-clipping')).toBe(true);
        // Stopped: the meters fall.
        act(() => useArrangementStore.setState({ isPlaying: false }));
        await act(frame);
        expect((container.querySelector<HTMLElement>('.mixer-meter > span'))!.style.transform).toBe('scaleY(0)');
    });

    it('mutes and solos with one step of undo each, and fades back a strip that is not heard', () => {
        const { container } = render(<MixerDrawer />);
        const strips = () => [...container.querySelectorAll('.mixer-strip:not(.mixer-strip--master)')].map((el) => el.classList.contains('is-silent'));
        expect(strips()).toEqual([false, false]);
        fireEvent.click(screen.getByLabelText('Solo Drums'));
        expect(useArrangementStore.getState().arrangement!.tracks[1]!.solo).toBe(true);
        expect(screen.getByLabelText('Solo Drums')).toHaveAttribute('aria-pressed', 'true');
        // Lead is left out by the solo.
        expect(strips()).toEqual([true, false]);
        fireEvent.click(screen.getByLabelText('Mute Drums'));
        expect(strips()).toEqual([true, true]);
        expect(useHistoryStore.getState().cursor).toBe(2);
        act(() => useArrangementStore.getState().undo());
        expect(useArrangementStore.getState().arrangement!.tracks[1]!.mute).toBeUndefined();
        expect(strips()).toEqual([true, false]);
    });

    it('moves the fader as one step of undo, by the keys too', () => {
        render(<MixerDrawer />);
        const fader = screen.getByLabelText('Lead gain');
        fireEvent.keyDown(fader, { key: 'ArrowDown', shiftKey: true });
        expect(useArrangementStore.getState().arrangement!.tracks[0]!.gainDb).toBe(-3);
        expect(screen.getAllByText('-3.0 dB')).toHaveLength(1);
        expect(useHistoryStore.getState().cursor).toBe(1);
    });
});

describe('the core\'s meters', () => {
    afterEach(() => {
        useCoreRuntime.setState({ hub: null });
        useArrangementStore.getState().setArrangement(null);
    });

    it('meters a track the song brings in at once, from the level its output holds already', async () => {
        // The engine says a level only when it changes: a steady output says nothing more.
        const values = new Map([['lead-out.peak_left', '0.5'], ['lead-out.peak_right', '0.25']]);
        const hub = { get: (ref: string) => values.get(ref), subscribe: () => () => {} } as unknown as CoreValueHub;
        useCoreRuntime.setState({ hub });
        const session = {
            patch: docFromLines([
                'node lead timeline.track', 'node lead-voice audio.poly', 'node lead-pan audio.pan', 'node lead-out audio.out',
                'wire lead.notes -> lead-voice.notes', 'wire lead-voice.audio -> lead-pan.audio', 'wire lead-pan.audio -> lead-out.audio',
                'wire lead.gain -> lead-out.volume',
            ]),
            on: () => () => {},
        } as unknown as CoreSession;
        const base: Arrangement = { name: 'M', tempoBpm: 120, ppq: 960, graph: { nodes: [], connections: [] }, tracks: [] };
        useArrangementStore.getState().setArrangement(base);
        let seen: ReadonlyMap<string, number> = new Map();
        const off = registerTimelineLevelWriter((levels) => { seen = levels; });
        const stop = attachCoreMixerLevels(session);
        const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        try {
            await act(frame);
            expect(seen.get('lead')).toBeUndefined();
            expect(seen.get('__master__')).toBe(0.5);
            // The song brings the track in; nothing changes on the output.
            act(() => useArrangementStore.getState().setArrangement({ ...base, tracks: [{ id: 'lead', ref: 'lead-voice', clips: [] }] }));
            await act(frame);
            expect(seen.get('lead')).toBe(0.5);
            expect(seen.get('lead-voice')).toBe(0.5);
        } finally {
            stop();
            off();
        }
    });

    it('says on the master meter that it shows the loudest output', () => {
        useArrangementStore.getState().setArrangement(arrangement);
        render(<MixerDrawer />);
        expect(hoverHint(screen.getByLabelText('Master mixer strip').querySelector('.mixer-master-meter')!)).toMatch(/loudest output/i);
    });
});

