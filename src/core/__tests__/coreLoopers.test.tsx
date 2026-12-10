/**
 * A looper on the core: its face lists its layers, each with a mute that is
 * an edit of its `mute<n>` input, and "Pause loopers" fires `pause` on every
 * looper and `play` on the ones held.
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CoreFace } from '../../components/Nodes/CoreFace';
import { CoreLivePanel } from '../../components/Nodes/CoreLiveFaces';
import { manifestForDynamic } from '../../engine/manifest';
import { useGraphStore } from '../../store/graphStore';
import { useCoreRuntime } from '../coreRuntime';
import { CoreValueHub } from '../coreValues';
import { heldLoopers, loopersIn, readAllInsides, toggleLoopers, unreadInsides } from '../coreLoopers';
import { CORE_PLUGIN_PREFIX, emptyOverlay, genericDefinition, projectGraph, type CoreModel } from '../projection';
import { docFromLines, type Kind } from '../protocol';
import shipped from './fixtures/kinds.json';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
// Two groups, one inside the other, each holding a looper.
KINDS.set('group.1', { id: 'group.1', in: [], out: [], patch: true } as unknown as Kind);
KINDS.set('group.2', { id: 'group.2', in: [], out: [], patch: true } as unknown as Kind);
const INSIDES: Record<string, string[]> = {
    'group.1': ['node inner audio.looper', 'node deeper group.2'],
    'group.2': ['node deepest audio.looper'],
};

function modelOf(lines: string[]): CoreModel {
    return { kinds: KINDS, patch: docFromLines(lines), layout: docFromLines([]) };
}

const frames: Array<() => void> = [];
let values = new Map<string, string>();
let say: (ref: string, value: string) => void = () => {};
const updateNodeData = vi.fn();
const fire = vi.fn(async (ref: string, _value?: number) => ({ ok: !ref.startsWith('broken.'), lines: [], reasons: ref.startsWith('broken.') ? ['no such node'] : [] }));

function attach(model: CoreModel) {
    values = new Map();
    const listeners = new Set<(ref: string, value: string) => void>();
    say = (ref, value) => {
        values.set(ref, value);
        for (const listener of listeners) listener(ref, value);
    };
    const session = {
        values,
        patch: model.patch,
        kinds: KINDS,
        on: (_event: string, listener: (ref: string, value: string) => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        watch: async () => ({ ok: true, lines: [], reasons: [] }),
        unwatch: async () => ({ ok: true, lines: [], reasons: [] }),
        fire,
        insides: new Map<string, { patch: ReturnType<typeof docFromLines>; layout: ReturnType<typeof docFromLines> }>(),
        readInside: vi.fn(async (kind: string) => {
            const inside = INSIDES[kind];
            if (!inside) return null;
            const read = { patch: docFromLines(inside), layout: docFromLines([]) };
            session.insides.set(kind, read);
            return read;
        }),
        status: 'live',
    };
    const hub = new CoreValueHub(session as unknown as ConstructorParameters<typeof CoreValueHub>[0], (flush) => void frames.push(flush));
    useCoreRuntime.setState({ hub, binding: { session } as never, status: 'live' });
    return session;
}

function tell(lines: Record<string, string>) {
    act(() => {
        for (const [ref, value] of Object.entries(lines)) say(ref, value);
        for (const flush of frames.splice(0)) flush();
    });
}

beforeEach(() => {
    useGraphStore.setState({ updateNodeData });
});

afterEach(() => {
    cleanup();
    updateNodeData.mockReset();
    fire.mockClear();
    frames.length = 0;
    useCoreRuntime.setState({ hub: null, binding: null, status: 'idle' });
});

describe('the looper face on the core', () => {
    const model = modelOf(['node loop audio.looper mute2=1', 'node pad ctl.lfo', 'node wired audio.looper', 'wire pad.value -> wired.mute1']);
    const nodes = projectGraph(model, emptyOverlay()).nodes;

    it('lists each recorded layer with a mute, and a mute is an edit of its input', () => {
        attach(model);
        render(<CoreLivePanel kind="audio.looper" node={nodes.get('loop')!} />);
        expect(screen.queryByRole('list', { name: 'loop layers' })).not.toBeNull();
        tell({ 'loop.layers': '3', 'loop.state': '3' });
        const rows = within(screen.getByRole('list', { name: 'loop layers' })).getAllByLabelText(/^Layer/);
        expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual(['Layer 1', 'Layer 2, muted', 'Layer 3']);
        // The muted one is drawn muted: a tinted row, and its mute pressed.
        expect(rows[1]!.classList.contains('is-muted')).toBe(true);
        const unmute = screen.getByRole('button', { name: 'Unmute Layer 2' });
        expect(unmute.getAttribute('aria-pressed')).toBe('true');
        fireEvent.click(unmute);
        expect(updateNodeData).toHaveBeenLastCalledWith('loop', { mute2: 0 });
        fireEvent.click(screen.getByRole('button', { name: 'Mute Layer 3' }));
        expect(updateNodeData).toHaveBeenLastCalledWith('loop', { mute3: 1 });
    });

    it('silences every layer in one edit, and unmutes them all once all are muted', () => {
        attach(model);
        const { rerender } = render(<CoreLivePanel kind="audio.looper" node={nodes.get('loop')!} />);
        expect((screen.getByRole('button', { name: 'Silence every layer' }) as HTMLButtonElement).disabled).toBe(true);
        tell({ 'loop.layers': '2' });
        fireEvent.click(screen.getByRole('button', { name: 'Silence every layer' }));
        expect(updateNodeData).toHaveBeenCalledTimes(1);
        expect(updateNodeData).toHaveBeenLastCalledWith('loop', { mute1: 1, mute2: 1 });
        const all = projectGraph(modelOf(['node loop audio.looper mute1=1 mute2=1']), emptyOverlay()).nodes.get('loop')!;
        rerender(<CoreLivePanel kind="audio.looper" node={all} />);
        const unmute = screen.getByRole('button', { name: 'Unmute every layer' });
        expect(unmute.getAttribute('aria-pressed')).toBe('true');
        fireEvent.click(unmute);
        expect(updateNodeData).toHaveBeenLastCalledWith('loop', { mute1: 0, mute2: 0 });
    });

    it('lists a muted number with no layer yet, as the take that comes next', () => {
        attach(model);
        render(<CoreLivePanel kind="audio.looper" node={nodes.get('loop')!} />);
        tell({ 'loop.layers': '1' });
        expect(screen.getByLabelText('Layer 2, muted, not recorded yet').textContent).toContain('next take');
    });

    it('shows a mute a wire drives as what the wire brings, with no button to press', () => {
        attach(model);
        render(<CoreLivePanel kind="audio.looper" node={nodes.get('wired')!} />);
        tell({ 'wired.layers': '1', 'pad.value': '1' });
        const mute = screen.getByRole('button', { name: 'Unmute Layer 1' }) as HTMLButtonElement;
        expect(mute.disabled).toBe(true);
        expect(mute).toHaveAccessibleDescription('Muted by pad.value');
        tell({ 'pad.value': '0' });
        expect(screen.getByRole('button', { name: 'Mute Layer 1' })).toBeTruthy();
        // Nothing of its own to silence: the one layer is the wire's.
        expect((screen.getByRole('button', { name: 'Silence every layer no wire mutes' }) as HTMLButtonElement).disabled).toBe(true);
    });

    it('gives each layer row the list item role', () => {
        attach(model);
        render(<CoreLivePanel kind="audio.looper" node={nodes.get('loop')!} />);
        tell({ 'loop.layers': '2' });
        const list = screen.getByRole('list', { name: 'loop layers' });
        expect(within(list).getAllByRole('listitem').map((row) => row.getAttribute('aria-label'))).toEqual(['Layer 1', 'Layer 2, muted']);
    });

    it('says the bulk mute leaves a layer a wire mutes alone, only when there is one', () => {
        attach(model);
        render(<CoreLivePanel kind="audio.looper" node={nodes.get('wired')!} />);
        tell({ 'wired.layers': '2', 'pad.value': '0' });
        const bulk = screen.getByRole('button', { name: 'Silence every layer no wire mutes' });
        fireEvent.click(bulk);
        expect(updateNodeData).toHaveBeenLastCalledWith('wired', { mute2: 1 });
        cleanup();
        render(<CoreLivePanel kind="audio.looper" node={nodes.get('loop')!} />);
        tell({ 'loop.layers': '2' });
        expect(screen.getByRole('button', { name: 'Silence every layer' })).toBeTruthy();
    });

    it('says a held loop is paused, in a tinted chip', () => {
        attach(model);
        render(<CoreLivePanel kind="audio.looper" node={nodes.get('loop')!} />);
        tell({ 'loop.state': '6' });
        const chip = screen.getByText('Paused').closest('.oj-chip')!;
        expect(chip.classList.contains('oj-chip--warning')).toBe(true);
        tell({ 'loop.state': '2' });
        expect(screen.getByText('Recording').closest('.oj-chip')!.classList.contains('oj-chip--danger')).toBe(true);
    });

    it('gives the mutes no dials on the generic face, and pause a trigger button', () => {
        attach(model);
        const kind = KINDS.get('audio.looper')!;
        render(<CoreFace node={nodes.get('loop')!} manifest={manifestForDynamic(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind))} kind={kind} />);
        expect(screen.queryByRole('slider', { name: /mute/i })).toBeNull();
        expect(screen.getAllByRole('slider').length).toBeGreaterThanOrEqual(3);
        fireEvent.click(screen.getByRole('button', { name: 'loop: fire pause' }));
        expect(fire).toHaveBeenCalledWith('loop.pause', undefined);
    });
});

describe('Pause loopers on the core', () => {
    const model = modelOf(['node a audio.looper', 'node lp audio.lowpass', 'node b audio.looper']);

    it('finds the loopers of the patch, and those a pause holds', () => {
        const session = attach(model);
        expect(loopersIn(session)).toEqual(['a', 'b']);
        expect(heldLoopers(session)).toEqual([]);
        values.set('b.state', '6');
        values.set('a.state', '3');
        expect(heldLoopers(session)).toEqual(['b']);
    });

    it('holds every looper, and with one held lets the held ones go on', async () => {
        const session = attach(model);
        await toggleLoopers(session);
        expect(fire.mock.calls).toEqual([['a.pause'], ['b.pause']]);
        fire.mockClear();
        values.set('a.state', '6');
        values.set('b.state', '5');
        await toggleLoopers(session);
        // A stopped looper is not held: play would start it from its beginning.
        expect(fire.mock.calls).toEqual([['a.play']]);
    });

    it('finds loopers inside groups by their path, reading the insides it has not read', async () => {
        const session = attach(modelOf(['node a audio.looper', 'node g group.1']));
        expect(loopersIn(session)).toEqual(['a']);
        expect(unreadInsides(session)).toEqual(['group.1']);
        await readAllInsides(session);
        expect(unreadInsides(session)).toEqual([]);
        expect(loopersIn(session)).toEqual(['a', 'g/inner', 'g/deeper/deepest']);
        values.set('g/deeper/deepest.state', '6');
        expect(heldLoopers(session)).toEqual(['g/deeper/deepest']);
    });

    it('holds the loopers inside groups too, reading the insides first', async () => {
        const session = attach(modelOf(['node a audio.looper', 'node g group.1']));
        await toggleLoopers(session);
        expect(fire.mock.calls).toEqual([['a.pause'], ['g/inner.pause'], ['g/deeper/deepest.pause']]);
        fire.mockClear();
        values.set('g/inner.state', '6');
        await toggleLoopers(session);
        expect(fire.mock.calls).toEqual([['g/inner.play']]);
    });

    it('says what the engine refused', async () => {
        const session = attach(modelOf(['node broken audio.looper', 'node a audio.looper']));
        expect(await toggleLoopers(session)).toEqual(['no such node']);
    });
});
