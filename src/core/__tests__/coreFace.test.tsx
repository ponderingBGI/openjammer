/**
 * The generic core face: a driven input's dial moves with its cable, and the
 * from and what it brings now; text and colour inputs are edited in place.
 */

import { faceInputs } from '../faceInputs';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CoreFace } from '../../components/Nodes/CoreFace';
import { CoreLivePanel } from '../../components/Nodes/CoreLiveFaces';
import { manifestForDynamic } from '../../engine/manifest';
import { useGraphStore } from '../../store/graphStore';
import { useCoreRuntime } from '../coreRuntime';
import { useCoreAudioSettings } from '../coreAudioSettings';
import { CoreValueHub } from '../coreValues';
import { CORE_PLUGIN_PREFIX, emptyOverlay, genericDefinition, projectGraph, type CoreModel } from '../projection';
import { writeWav } from '../coreSamples';
import { docFromLines, type Kind } from '../protocol';
import shipped from './fixtures/kinds';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
/** A kind somebody made: many triggers, and no panel of its own. */
const PLAIN = 'test.triggers';
KINDS.set(PLAIN, { ...KINDS.get('audio.looper')!, id: PLAIN });
const PATCH = [
    'node lfo ctl.lfo rate=0.5',
    'node sweep ctl.scale low=200 high=2400',
    'node lp audio.lowpass',
    'node join text.join a="hi"',
    'node plasma picture.plasma',
    'node sf audio.soundfont',
    `node sp audio.sampler zone1=blob:${'b'.repeat(64)}:piano.wav`,
    'node v audio.voice family=8',
    'node clock ctl.transport',
    'node mic audio.in',
    `node loop ${PLAIN}`,
    'node p ctl.pulse',
    'wire p.tick -> loop.stop',
    `node smp audio.sample sample=blob:${'c'.repeat(64)}:kick.wav`,
    'wire lfo.value -> sweep.value',
    'wire sweep.value -> lp.cutoff',
    'node keys midi.in',
    'node organ audio.organ',
    'wire keys.notes -> organ.notes',
    'wire keys.sustain -> organ.pedal',
    'wire keys.bend -> organ.bend',
    'wire lfo.value -> organ.transpose',
];
const model: CoreModel = { kinds: KINDS, patch: docFromLines(PATCH), layout: docFromLines([]) };
const nodes = projectGraph(model, emptyOverlay()).nodes;

function face(id: string) {
    const node = nodes.get(id)!;
    const kind = KINDS.get(model.patch.nodes.get(id)!.kind)!;
    const manifest = manifestForDynamic(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind));
    return render(<CoreFace node={node} manifest={manifest} kind={kind} />);
}

const frames: Array<() => void> = [];
let say: (ref: string, value: string) => void = () => {};
const updateNodeData = vi.fn();
const setInput = vi.fn(async () => true);
const fire = vi.fn(async (ref: string, _value?: number) => ({ ok: !ref.endsWith('.undo'), lines: [], reasons: ref.endsWith('.undo') ? ['the looper is busy'] : [] }));

beforeEach(() => {
    const values = new Map<string, string>();
    const listeners = new Set<(ref: string, value: string) => void>();
    say = (ref, value) => {
        values.set(ref, value);
        for (const listener of listeners) listener(ref, value);
    };
    const session = {
        values,
        patch: model.patch,
        insides: new Map(),
        kinds: KINDS,
        on: (_event: string, listener: (ref: string, value: string) => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        watch: async () => ({ ok: true, lines: [], reasons: [] }),
        // `fetch <hash>`: the bytes of a short WAV, so a loaded sample draws its shape.
        request: async () => ({ ok: true, lines: [{ head: 'blob', rest: `${'c'.repeat(64)} 0 0 ${Buffer.from(writeWav([new Float32Array(480).fill(0.5)], 48_000)).toString('base64')}` }], reasons: [] }),
        unwatch: async () => ({ ok: true, lines: [], reasons: [] }),
        fire,
    };
    const hub = new CoreValueHub(session as unknown as ConstructorParameters<typeof CoreValueHub>[0], (flush) => void frames.push(flush));
    useCoreRuntime.setState({ hub, binding: { session, model: () => model, setInput } as never, status: 'live' });
    useGraphStore.setState({ updateNodeData, nodes });
});

afterEach(() => {
    cleanup();
    updateNodeData.mockReset();
    setInput.mockClear();
    fire.mockClear();
    useCoreRuntime.setState({ hub: null, binding: null, status: 'idle' });
});

describe('CoreFace', () => {
    it('gives each trigger input a button that fires it, beside a wire, and none to an input that follows the transport', async () => {
        face('loop');
        const triggers = screen.getByRole('group', { name: 'loop triggers' });
        expect(within(triggers).getAllByRole('button').map((b) => b.textContent)).toEqual(['Press', 'Record', 'Play', 'Stop', 'Pause', 'Clear', 'Undo', 'Drop', 'Back']);
        expect(screen.queryByRole('button', { name: 'loop: fire beat' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'loop: fire record' }));
        expect(fire).toHaveBeenCalledWith('loop.record');
        // A wired trigger still fires, and says what else drives it.
        const stop = screen.getByRole('button', { name: 'loop: fire stop' });
        expect(stop).toHaveAccessibleDescription('Pressed by p, tick too');
        // A refusal is said on the face.
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'loop: fire undo' }));
        });
        expect(screen.getByRole('alert').textContent).toBe('the looper is busy');
    });

    it('keeps Space and Enter on a focused trigger button, away from the canvas keymap', () => {
        const { container } = face('loop');
        const heard = vi.fn();
        window.addEventListener('keydown', heard);
        try {
            const record = screen.getByRole('button', { name: 'loop: fire record' });
            for (const [key, code] of [[' ', 'Space'], ['Enter', 'Enter']] as const) {
                // Not prevented: the button's own activation still fires it.
                expect(fireEvent.keyDown(record, { key, code })).toBe(true);
            }
            expect(heard).not.toHaveBeenCalled();
            // Space elsewhere on the face still reaches the canvas.
            fireEvent.keyDown(container.firstElementChild!, { key: ' ', code: 'Space' });
            expect(heard).toHaveBeenCalledTimes(1);
        } finally {
            window.removeEventListener('keydown', heard);
        }
    });

    it('gives a transport the few controls that matter, and sockets for the rest', () => {
        face('clock');
        expect(screen.getAllByRole('slider').map((dial) => dial.getAttribute('aria-label'))).toEqual(['Tempo', 'Beats', 'Count-in']);
        expect(screen.getAllByRole('checkbox', { name: 'Loop' })).toHaveLength(1);
        expect(screen.queryByRole('button')).toBeNull();
        expect(screen.queryByRole('textbox')).toBeNull();
        expect([...faceInputs(KINDS.get('ctl.transport')!)].sort()).toEqual(['bpm', 'count_in', 'loop', 'per_bar']);
    });

    it('turns the dial of a driven input with what the cable brings, and lets no hand turn it', () => {
        face('lp');
        const dial = screen.getByRole('slider', { name: /cutoff/i });
        act(() => {
            say('sweep.value', '1234.5');
            for (const flush of frames.splice(0)) flush();
        });
        expect(dial.getAttribute('aria-valuenow')).toBe('1234.5');
        fireEvent.keyDown(dial, { key: 'ArrowUp' });
        expect(updateNodeData).not.toHaveBeenCalled();
        // It is there once: nothing lists it again.
        expect(screen.queryByRole('list', { name: 'Driven inputs' })).toBeNull();
    });

    it('does not read out what a keyboard brings along with its notes, only what else has no dial', () => {
        face('organ');
        expect(within(screen.getByRole('list', { name: 'Driven inputs' })).getAllByRole('listitem').map((row) => row.textContent)).toEqual([expect.stringMatching(/^transpose/i)]);
    });

    it('draws a number of a hand and one of a cable as the same dials', () => {
        face('sweep');
        const dials = screen.getAllByRole('slider');
        expect(dials.map((dial) => dial.getAttribute('aria-readonly'))).toContain('true');
    });

    it('edits a text input in place, written when the person is done', () => {
        face('join');
        const a = screen.getByLabelText('join a') as HTMLInputElement;
        expect(a.value).toBe('hi');
        fireEvent.change(a, { target: { value: 'hello' } });
        expect(updateNodeData).not.toHaveBeenCalled();
        fireEvent.keyDown(a, { key: 'Enter' });
        expect(updateNodeData).toHaveBeenCalledWith('join', { a: 'hello' });
    });

    it('edits a colour input with a colour well, keeping its alpha', () => {
        face('plasma');
        const low = screen.getByLabelText('plasma low') as HTMLInputElement;
        // 0.2 of full light, as a screen shows it.
        expect(low.value).toBe('#00007c');
        fireEvent.change(low, { target: { value: '#ff0000' } });
        expect(updateNodeData).toHaveBeenCalledWith('plasma', { low: [1, 0, 0, 1] });
    });

    it('gives every bytes input a well to load a file, and says what it names', () => {
        face('sf');
        expect(screen.getByRole('button', { name: 'sf font: load' })).toBeTruthy();
        expect((document.querySelector('[data-core-blob-input="sf.font"]') as HTMLInputElement).accept).toBe('.sf2');
        cleanup();
        // A sampler's zones are drawn by its live panel (the Sampler card), not as wells below it.
        face('sp');
        expect(document.querySelectorAll('[data-core-blob]')).toHaveLength(0);
        cleanup();
        render(<CoreLivePanel kind="audio.sampler" node={nodes.get('sp')!} />);
        expect(document.querySelector('[data-core-blob-input="sp.zone1"]')).not.toBeNull();
    });

    it('keeps a control to replace a loaded sample from the keyboard', async () => {
        render(<CoreLivePanel kind="audio.sample" node={nodes.get('smp')!} />);
        const replace = await screen.findByRole('button', { name: 'Replace kick.wav…' });
        const input = document.querySelector('[data-core-sample-input="smp"]') as HTMLInputElement;
        const chosen = vi.spyOn(input, 'click');
        replace.focus();
        expect(document.activeElement).toBe(replace);
        fireEvent.click(replace);
        expect(chosen).toHaveBeenCalled();
    });

    it('lets a singer hear themselves, once the microphone has a track', () => {
        const mic = nodes.get('mic')!;
        useCoreAudioSettings.setState({ listed: true });
        const { rerender } = render(<CoreLivePanel kind="audio.in" node={mic} />);
        expect(screen.queryByRole('checkbox', { name: 'Hear yourself' })).toBeNull();
        rerender(<CoreLivePanel kind="audio.in" node={{ ...mic, data: { ...mic.data, coreMicTrack: { id: 'sung', live: false } } }} />);
        const live = screen.getByRole('checkbox', { name: 'Hear yourself' });
        expect(live).not.toBeChecked();
        fireEvent.click(live);
        expect(setInput).toHaveBeenCalledWith('sung', 'monitor', '1', 'Hear yourself');
    });

    it('offers a microphone nobody hears to be heard, and says nothing on one that is', () => {
        const mic = nodes.get('mic')!;
        useCoreAudioSettings.setState({ listed: true });
        const { rerender } = render(<CoreLivePanel kind="audio.in" node={{ ...mic, data: { ...mic.data, coreMicUnheard: true } }} />);
        expect(screen.getByRole('button', { name: 'Hear yourself' })).toBeEnabled();
        rerender(<CoreLivePanel kind="audio.in" node={{ ...mic, data: { ...mic.data, coreMicUnheard: undefined } }} />);
        expect(screen.queryByRole('button', { name: 'Hear yourself' })).toBeNull();
    });
});
