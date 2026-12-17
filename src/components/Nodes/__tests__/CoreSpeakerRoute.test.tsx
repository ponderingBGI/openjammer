import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SpeakerNode } from '../SpeakerNode';
import { useGraphStore } from '../../../store/graphStore';
import { useHistoryStore } from '../../../store/historyStore';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { useCoreLive } from '../../../core/coreLiveStore';
import { _resetCoreAudioSettings, routeItems } from '../../../core/coreAudioSettings';
import type { CoreSession } from '../../../core/CoreSession';
import type { CoreDevice } from '../../../core/coreLive';

const where = vi.hoisted(() => ({ page: false }));

vi.mock('../../../core/coreSwitch', async (actual) => ({
    ...(await actual<typeof import('../../../core/coreSwitch')>()),
    isCoreMode: () => true,
    inWebCore: () => where.page,
}));

vi.mock('../../../audio/executor', () => ({
    getExecutor: () => ({ setSpeakerDevice: vi.fn(), setSpeakerVolume: vi.fn(), subscribeSignalLevels: () => () => {} }),
}));

const device = (name: string, current = false): CoreDevice => ({ name, isDefault: false, current, channels: 2, rate: 48000, rates: [48000] });
const OUTPUTS = [device('null'), device('Speakers', true), device('Headphones'), device('USB "Cue" Box')];
const AUDIO = { device: 'Speakers', rate: 48000, channels: 2, period: 256, ahead: 1920, latencyMs: 40, askedMs: 40, played: 0, underruns: 0, silent: 0, longest: 0, heldMs: 0, muted: false, sounding: null, recording: 0, rolling: 0 };

/** An engine that lists OUTPUTS and takes a route to any of them, or refuses as told. */
function engine(asked: string[], refuse?: string) {
    const route = (node: string, name: string | null) => {
        asked.push(name === null ? `route ${node}` : `route ${node} ${name}`);
        if (refuse) return { ok: false, gone: false, lines: [], reasons: [refuse] };
        const lines = name === null ? [] : [{ head: 'route', rest: `${node} device="${name.replace(/"/g, '\\"')}" state=opening` }];
        return { ok: true, lines: [{ head: 'audio', rest: 'device="Speakers" rate=48000' }, ...lines], reasons: [] };
    };
    return {
        devices: async () => ({ outputs: OUTPUTS, inputs: [] }),
        route: async (node: string, name: string | null) => route(node, name),
    } as unknown as CoreSession;
}

function speaker() {
    const id = useGraphStore.getState().addNode('speaker', { x: 0, y: 0 });
    return useGraphStore.getState().nodes.get(id)!;
}

describe('the speaker face on the core: an output device per node', () => {
    beforeEach(() => {
        where.page = false;
        useGraphStore.setState({ nodes: new Map(), connections: new Map(), connectionsByNode: new Map(), rootNodeIds: [], selectedNodeIds: new Set(), selectedConnectionIds: new Set(), clipboard: null, version: 0 });
        useHistoryStore.getState().clear();
        useCoreLive.setState({ audio: AUDIO, audioKnown: true, routes: {} });
    });
    afterEach(() => {
        useCoreRuntime.setState({ binding: null, status: 'idle' });
        useCoreLive.setState({ audio: null, audioKnown: false, routes: {} });
        _resetCoreAudioSettings();
    });

    it('lists the main output and the engine\'s own outputs, not the null device nor the main one', () => {
        expect(routeItems(OUTPUTS, undefined).map((item) => item.label)).toEqual(['Main output', 'Headphones', 'USB "Cue" Box']);
        // A device chosen that is not listed now (unplugged) is still shown as chosen.
        expect(routeItems(OUTPUTS, 'Gone').at(-1)).toEqual({ id: 'Gone', label: 'Gone' });
    });

    it('routes the node to a device the engine listed, and back to the main output, writing nothing to the patch', async () => {
        const asked: string[] = [];
        useCoreRuntime.setState({ binding: { session: engine(asked) } as never, status: 'live' });
        const node = speaker();
        useHistoryStore.getState().clear();
        const before = JSON.stringify(node.data);
        render(<SpeakerNode node={node} />);
        const picker = screen.getByRole('combobox', { name: `${node.id} output device` });
        expect(picker.textContent).toContain('Main output');
        fireEvent.click(picker);
        await waitFor(() => expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Main output', 'Headphones', 'USB "Cue" Box']));
        fireEvent.click(screen.getByRole('option', { name: /Headphones/ }));
        await waitFor(() => expect(asked).toEqual([`route ${node.id} Headphones`]));
        await waitFor(() => expect(picker.textContent).toContain('Headphones'));
        expect(useCoreLive.getState().routes[node.id]).toMatchObject({ device: 'Headphones', state: 'opening' });
        // Not an edit: the node's data and undo are as they were.
        expect(JSON.stringify(useGraphStore.getState().nodes.get(node.id)!.data)).toBe(before);
        expect(useHistoryStore.getState().canUndo()).toBe(false);

        fireEvent.click(picker);
        fireEvent.click(await screen.findByRole('option', { name: /Main output/ }));
        await waitFor(() => expect(asked).toEqual([`route ${node.id} Headphones`, `route ${node.id}`]));
        await waitFor(() => expect(picker.textContent).toContain('Main output'));
    });

    it('closes the list on a press outside it, and keeps it open on a press inside', async () => {
        useCoreRuntime.setState({ binding: { session: engine([]) } as never, status: 'live' });
        const node = speaker();
        render(<SpeakerNode node={node} />);
        const picker = screen.getByRole('combobox', { name: `${node.id} output device` });
        fireEvent.click(picker);
        const option = await screen.findByRole('option', { name: /Headphones/ });
        fireEvent.pointerDown(option);
        expect(screen.queryAllByRole('option')).not.toHaveLength(0);
        fireEvent.pointerDown(document.body);
        await waitFor(() => expect(screen.queryAllByRole('option')).toHaveLength(0));
    });

    it('offers no device for a speaker inside a group, which the engine routes not', () => {
        useCoreRuntime.setState({ binding: { session: engine([]) } as never, status: 'live' });
        const node = { ...speaker(), id: 'g/out' };
        render(<SpeakerNode node={node} />);
        expect(screen.queryByRole('combobox')).toBeNull();
        // The mute stays.
        expect(screen.getByRole('button', { name: 'Mute speaker' })).toBeTruthy();
    });

    it('shows an unplugged device as a tinted pill, and its latency while it plays', () => {
        useCoreRuntime.setState({ binding: { session: engine([]) } as never, status: 'live' });
        const node = speaker();
        const route = { node: node.id, device: 'Headphones', state: 'away' as const, latencyMs: 0, driftPpm: 0, underruns: 0 };
        useCoreLive.setState({ routes: { [node.id]: route } });
        const { container } = render(<SpeakerNode node={node} />);
        const pill = container.querySelector('[data-core-route-state="away"]')!;
        expect(pill.textContent).toBe('Unplugged');
        expect(pill.className).toMatch(/warn/);
        expect(screen.getByRole('combobox', { name: `${node.id} output device` }).textContent).toContain('Headphones');
        act(() => useCoreLive.setState({ routes: { [node.id]: { ...route, state: 'playing', latencyMs: 45.3 } } }));
        expect(container.querySelector('[data-core-route-state="away"]')).toBeNull();
        expect(container.querySelector('[data-core-route-state="playing"]')!.textContent).toBe('45 ms out');
    });

    it('says why the engine refused a route, and changes nothing', async () => {
        const asked: string[] = [];
        useCoreRuntime.setState({ binding: { session: engine(asked, '"Headphones" is not an output the engine listed') } as never, status: 'live' });
        const node = speaker();
        render(<SpeakerNode node={node} />);
        const picker = screen.getByRole('combobox', { name: `${node.id} output device` });
        fireEvent.click(picker);
        fireEvent.click(await screen.findByRole('option', { name: /Headphones/ }));
        expect((await screen.findByRole('alert')).textContent).toMatch(/not an output the engine listed/);
        expect(picker.textContent).toContain('Main output');
    });

    it('cannot be chosen while nothing is played, and is not there in a page', () => {
        useCoreRuntime.setState({ binding: { session: engine([]) } as never, status: 'live' });
        useCoreLive.setState({ audio: null });
        const node = speaker();
        const { unmount } = render(<SpeakerNode node={node} />);
        expect(screen.getByRole('combobox', { name: `${node.id} output device` })).toHaveProperty('disabled', true);
        unmount();
        where.page = true;
        useCoreLive.setState({ audio: AUDIO, routes: { [node.id]: { node: node.id, device: 'X', state: 'away', latencyMs: 0, driftPpm: 0, underruns: 0 } } });
        const { container } = render(<SpeakerNode node={node} />);
        expect(screen.queryByRole('combobox')).toBeNull();
        expect(container.querySelector('[data-core-route-state]')).toBeNull();
    });
});
