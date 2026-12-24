import { getHintState, NodeRestContext } from '@openjammer/oj-ui';
/**
 * The old Sampler, Sampler Visual, Instrument, Recorder and Microphone cards
 * on the core, against the fake engine: a real `CoreSession` and the graph
 * store attached to it, so each control is followed to the line the engine
 * hears and to what the patch then holds, and each edit to its one step of
 * undo.
 *
 * - the Sampler's slot, root, zones, library choice and dials write
 *   `zone<n>`, `root<n>`, `level` and the envelope of an `audio.sampler`;
 * - its key map (the old Sampler Visual) says which zone each key plays;
 * - the picker makes a card another instrument, or writes a font's `bank` and `preset`;
 * - the Recorder fires `start` and `stop` (not edits) and lists its takes;
 * - the Microphone's meter reads `peak` and its device moves the engine's input.
 */

import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CoreFace } from '../../components/Nodes/CoreFace';
import { CoreLivePanel } from '../../components/Nodes/CoreLiveFaces';
import { manifestForDynamic } from '../../engine/manifest';
import { useCanvasStore } from '../../store/canvasStore';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { attachCoreGraph, type CoreGraphBinding } from '../coreGraph';
import { useCoreLibraryPanel } from '../coreLibraryPanel';
import { useCoreLive } from '../coreLiveStore';
import { _resetCoreAudioSettings, useCoreAudioSettings } from '../coreAudioSettings';
import { useCoreRuntime } from '../coreRuntime';
import { CoreSession } from '../CoreSession';
import { CoreValueHub } from '../coreValues';
import { panelShows, voiceFamilyOf, VOICE_FAMILIES } from '../liveFaces';
import { soundfontNumberOf } from '../coreInstruments';
import { RECORDED } from '../recorded';
import { CORE_PLUGIN_PREFIX, genericDefinition, settle as placeLoose } from '../projection';
import { docFromLines, printConst, type Kind } from '../protocol';
import { faceInputs } from '../faceInputs';
import { hiddenInputCount, inputShown } from '../shownInputs';
import { writeWav, type SoundLetGo } from '../coreSamples';
import { FakeEngine } from './fakeEngine';
import shipped from './fixtures/kinds';

/** What a control says on hover, through the one hint system: its hint, then its explain words. */
function hoverHint(element: Element): string {
    fireEvent.pointerEnter(element, { pointerType: 'mouse' });
    const target = getHintState().target;
    return [target?.hint, target?.explain].filter(Boolean).join(' ');
}

const KINDS = shipped as Kind[];
const kindOf = (id: string) => KINDS.find((kind) => kind.id === id)!;
const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const C = 'c'.repeat(64);

const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

let binding: CoreGraphBinding | null = null;
let session: CoreSession | null = null;

/** A page on a fake engine that knows the shipped kinds, with the store and the faces' runtime attached to it. */
async function served(patch: string[], replies: Record<string, string[]> = {}) {
    const engine = new FakeEngine(patch);
    engine.reply = (line) => {
        if (line === 'kinds') return KINDS.map((kind) => `kind ${JSON.stringify(kind)}`);
        if (line === 'missing') return [];
        return replies[line] ?? null;
    };
    session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: engine.connect, reconnect: false });
    binding = attachCoreGraph(session);
    useHistoryStore.getState().clear();
    await session.connect();
    await binding.idle();
    const hub = new CoreValueHub(session, (flush) => flush());
    useCoreRuntime.setState({ binding, hub, status: 'live' });
    return { engine, session, binding };
}

async function settle() {
    for (let i = 0; i < 8; i++) await act(turn);
    await act(async () => {
        await binding?.idle();
    });
}

const node = (id: string) => useGraphStore.getState().nodes.get(id)!;
const set = (engine: FakeEngine, ref: string) => {
    const [id, port] = ref.split('.') as [string, string];
    return engine.patch.nodes.get(id)?.sets.get(port);
};
const heard = (engine: FakeEngine, start: string) => engine.heard.map((h) => h.line).filter((line) => line.startsWith(start));
/** A value the engine says to every page, as a watched output brings it. */
const say = (engine: FakeEngine, ref: string, value: string) => {
    for (const client of engine.clients) (client as unknown as { say: (lines: string[]) => void }).say([`value ${ref} ${value}`]);
};

afterEach(() => {
    cleanup();
    useCanvasStore.setState({ openNodeId: null, roomNodeId: null });
    binding?.detach();
    binding = null;
    session?.close();
    session = null;
    useHistoryStore.getState().clear();
    useCoreRuntime.setState({ hub: null, binding: null, status: 'idle' });
    useCoreLive.setState({ takes: {}, input: null, audioKnown: false, missing: new Map() });
    _resetCoreAudioSettings();
});

/** The names of the dials on the face, and of those the fold holds until the card is opened. */
function dials(): { face: string[]; fold: string[] } {
    const all = screen.queryAllByRole('slider');
    const names = (sliders: HTMLElement[]) => sliders.map((slider) => slider.getAttribute('aria-label') ?? slider.textContent ?? '');
    const isFolded = (slider: HTMLElement) => slider.closest('.oj-node__fold') !== null;
    return { face: names(all.filter((slider) => !isFolded(slider))), fold: names(all.filter(isFolded)) };
}

/** What a person chooses in the library for the card that waits. */
const choose = (sound: SoundLetGo) => act(() => {
    const library = useCoreLibraryPanel.getState();
    library.waits!.take(sound);
    library.waitedFor(library.waits!.node);
});

describe('the Sampler card on an audio.sampler', () => {
    it('sets a root by typing it, one undo step, and -1 leaves it to the file', async () => {
        const { engine } = await served([`node smp audio.sampler zone1=blob:${A}:piano.wav`]);
        render(<CoreLivePanel kind="audio.sampler" node={node('smp')} />);
        const root = screen.getByLabelText(/^Zone 1 root, C4, from the file/);
        const wrap = root.closest('.core-sampler__root') as HTMLElement;
        fireEvent.click(root);
        const field = within(wrap).getByRole('spinbutton', { name: 'Edit value' });
        fireEvent.change(field, { target: { value: '64' } });
        fireEvent.keyDown(field, { key: 'Enter' });
        await settle();
        expect(set(engine, 'smp.root1')).toBe('64');
        act(() => useHistoryStore.getState().undo());
        await settle();
        expect(set(engine, 'smp.root1')).toBeUndefined();
    });

    it('takes a library row dropped on the slot, and removes the sample with unset', async () => {
        const { engine } = await served(['node smp audio.sampler']);
        const { rerender } = render(<CoreLivePanel kind="audio.sampler" node={node('smp')} />);
        const slot = document.querySelector('.pads')!;
        const data = { types: ['application/x-openjammer-blob'], getData: (type: string) => (type === 'application/x-openjammer-blob' ? `blob:${B}:kick.wav` : ''), files: [] };
        // The drag type the canvas and the library use.
        const { BLOB_DRAG_TYPE } = await import('../nodeKeys');
        data.types = [BLOB_DRAG_TYPE];
        data.getData = (type: string) => (type === BLOB_DRAG_TYPE ? `blob:${B}:kick.wav` : '');
        // jsdom's drag events say no place.
        const drop = Object.defineProperties(createEvent.drop(slot, { dataTransfer: data }), { clientX: { value: 100 }, clientY: { value: 30 } });
        fireEvent(slot, drop);
        await waitFor(() => expect(set(engine, 'smp.zone1')).toBe(`blob:${B}:kick.wav`));
        rerender(<CoreLivePanel kind="audio.sampler" node={node('smp')} />);
        fireEvent.click(screen.getByRole('button', { name: 'Remove zone 1' }));
        await settle();
        expect(heard(engine, 'unset smp.zone1')).toHaveLength(1);
        expect(set(engine, 'smp.zone1')).toBeUndefined();
    });

    it('takes a sound out of the library, which opens for it and shows where it goes', async () => {
        const { engine } = await served(['node smp audio.sampler']);
        render(<CoreLivePanel kind="audio.sampler" node={node('smp')} />);
        const library = useCoreLibraryPanel.getState;
        const button = screen.getByRole('button', { name: 'Choose a sound for this pad' });
        const waits = () => document.querySelector('[data-empty-pad]')!.classList.contains('is-drop-target');
        fireEvent.click(button);
        expect([library().open, library().waits?.node, waits()]).toEqual([true, 'smp', true]);
        // Pressed again it still waits; closed, the library waits for nothing.
        fireEvent.click(button);
        await settle();
        expect([library().open, waits()]).toEqual([true, true]);
        act(() => library().close());
        expect([library().open, library().waits, waits()]).toEqual([false, null, false]);
        // One that stood there before stays.
        act(() => library().show());
        fireEvent.click(button);
        act(() => {
            library().waits!.take({ constant: `blob:${B}:kick.wav` });
            library().waitedFor('smp');
        });
        await waitFor(() => expect(set(engine, 'smp.zone1')).toBe(`blob:${B}:kick.wav`));
        expect([library().open, library().waits]).toEqual([true, null]);
        act(() => library().close());
    });

    it('waits for no sound once its card is gone', async () => {
        await served(['node smp audio.sampler']);
        const { unmount } = render(<CoreLivePanel kind="audio.sampler" node={node('smp')} />);
        fireEvent.click(screen.getByRole('button', { name: 'Choose a sound for this pad' }));
        unmount();
        expect(useCoreLibraryPanel.getState()).toMatchObject({ open: false, waits: null });
    });

    it('lists more zones, maps each key to the nearest root, and offers the next free zone', async () => {
        const { engine } = await served([`node smp audio.sampler zone1=blob:${A}:low.wav root1=48 zone2=blob:${B}:high.wav root2=72`]);
        render(<CoreLivePanel kind="audio.sampler" node={node('smp')} />);
        expect(screen.getByLabelText('Zone 2: high.wav')).toBeTruthy();
        const zoneAt = (key: number) => document.querySelector(`[data-map-key="${key}"]`)!.getAttribute('data-map-zone');
        expect(zoneAt(48)).toBe('1');
        // 60 is as near 48 as 72: the lower root plays it, as the kind chooses.
        expect(zoneAt(60)).toBe('1');
        expect(zoneAt(61)).toBe('2');
        expect(zoneAt(84)).toBe('2');
        fireEvent.click(screen.getByRole('button', { name: '+ Add a zone…' }));
        choose({ constant: `blob:${A}:third.wav` });
        await waitFor(() => expect(set(engine, 'smp.zone3')).toBe(`blob:${A}:third.wav`));
    });

    it('removes a zone with its root in one step of undo, and a row with only a root goes too', async () => {
        const { engine } = await served([`node smp audio.sampler zone1=blob:${A}:low.wav zone2=blob:${B}:high.wav root2=72 root3=50`]);
        const { rerender } = render(<CoreLivePanel kind="audio.sampler" node={node('smp')} />);
        fireEvent.click(screen.getByRole('button', { name: 'Remove zone 2' }));
        await settle();
        expect([set(engine, 'smp.zone2'), set(engine, 'smp.root2')]).toEqual([undefined, undefined]);
        expect(useHistoryStore.getState().cursor).toBe(1);
        rerender(<CoreLivePanel kind="audio.sampler" node={node('smp')} />);
        expect(screen.queryByLabelText(/^Zone 2/)).toBeNull();
        // Zone 3 holds a root and no sample: its remove takes the root, so the row goes.
        fireEvent.click(screen.getByRole('button', { name: 'Remove zone 3' }));
        await settle();
        expect(set(engine, 'smp.root3')).toBeUndefined();
        act(() => useHistoryStore.getState().undo());
        act(() => useHistoryStore.getState().undo());
        await settle();
        expect([set(engine, 'smp.zone2'), set(engine, 'smp.root2'), set(engine, 'smp.root3')]).toEqual([`blob:${B}:high.wav`, '72', '50']);
    });

    it('lets a later choice stand over a file still being read for the same zone', async () => {
        const { engine } = await served([`node smp audio.sampler zone1=blob:${A}:low.wav`]);
        render(<CoreLivePanel kind="audio.sampler" node={node('smp')} />);
        const file = new File([writeWav([new Float32Array(64)], 48_000).buffer as ArrayBuffer], 'late.wav');
        fireEvent.click(screen.getByRole('button', { name: 'Replace low.wav' }));
        choose({ name: 'a.wav', file: async () => file });
        fireEvent.click(screen.getByRole('button', { name: 'Remove low.wav' }));
        await settle();
        await settle();
        expect(set(engine, 'smp.zone1')).toBeUndefined();
        expect(heard(engine, 'set smp.zone1')).toEqual([]);
    });

    it('spans and marks the map from the transposed roots, a shared root marked by the zone that plays it', async () => {
        await served([`node smp audio.sampler zone1=blob:${A}:a.wav root1=60 zone2=blob:${B}:b.wav root2=60 transpose=48`]);
        render(<CoreLivePanel kind="audio.sampler" node={node('smp')} />);
        // Root 60 transposed up 48 is played by key 12, which the map now reaches.
        expect(document.querySelector('[data-map-key="12"]')).not.toBeNull();
        expect(document.querySelector('[data-map-key="12"]')!.getAttribute('data-map-zone')).toBe('1');
        const marks = [...document.querySelectorAll('.core-sampler__map-root')].map((mark) => mark.textContent);
        expect(marks).toEqual(['1']);
    });

    it('adds a zone past a wired one, and says why a file for it was refused', async () => {
        const { engine } = await served([`node smp audio.sampler zone1=blob:${A}:a.wav`, 'node rec audio.recorder', 'wire rec.take -> smp.zone2']);
        render(<CoreLivePanel kind="audio.sampler" node={node('smp')} />);
        fireEvent.click(screen.getByRole('button', { name: '+ Add a zone…' }));
        choose({ name: 'a.wav', file: async () => new File([new Uint8Array([1, 2, 3, 4])], 'noise.bin') });
        await settle();
        expect(screen.getByRole('alert').textContent).toMatch(/noise\.bin/);
        // The next one goes to zone 3: zone 2 plays what its wire brings.
        fireEvent.click(screen.getByRole('button', { name: '+ Add a zone…' }));
        choose({ constant: `blob:${B}:b.wav` });
        await waitFor(() => expect(set(engine, 'smp.zone3')).toBe(`blob:${B}:b.wav`));
    });

    /** The whole card, as it stands on the canvas. */
    const samplerCard = () => {
        const kind = kindOf('audio.sampler');
        return <>
            <CoreLivePanel kind={kind.id} node={node('smp')} />
            <CoreFace node={node('smp')} manifest={manifestForDynamic(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind))} kind={kind} />
        </>;
    };

    it('shows one place for a sound and nothing else while it has none', async () => {
        const { engine } = await served(['node smp audio.sampler loop=1 bend=0.5']);
        const { rerender } = render(samplerCard());
        expect(document.querySelectorAll('[data-empty-pad]')).toHaveLength(1);
        expect([screen.queryAllByRole('slider'), screen.queryAllByRole('checkbox'), document.querySelectorAll('[data-core-blob], [data-map-key]')].map((all) => all.length)).toEqual([0, 0, 0]);
        // Its first sound brings the pads, and the dials that shape them.
        fireEvent.click(screen.getByRole('button', { name: 'Choose a sound for this pad' }));
        choose({ constant: `blob:${B}:kick.wav` });
        await waitFor(() => expect(set(engine, 'smp.zone1')).toBe(`blob:${B}:kick.wav`));
        rerender(samplerCard());
        expect(document.querySelectorAll('[data-pad]')).toHaveLength(1);
        expect(dials()).toEqual({ face: [], fold: ['Attack', 'Level'] });
    });

    it('has the dials a hand goes to first behind its wave, and a driven one at rest too, which does not turn', async () => {
        await served([`node smp audio.sampler zone1=blob:${A}:low.wav level=1`, 'node lfo ctl.lfo', 'wire lfo.value -> smp.release']);
        render(<NodeRestContext.Provider value={{ open: false, tucked: (port) => port !== 'release' }}>{samplerCard()}</NodeRestContext.Provider>);
        expect(dials()).toEqual({ face: ['Release'], fold: ['Attack', 'Decay', 'Sustain', 'Transpose', 'Level'] });
        expect(screen.getByRole('slider', { name: 'Level' }).getAttribute('aria-valuenow')).toBe('1');
        expect(screen.getByRole('slider', { name: 'Release' }).getAttribute('aria-readonly')).toBe('true');
    });

    it('has a socket for each input once: at its dial, or in the list, where a panel\'s wait until wired', () => {
        // What a card lists above its face at first: the inputs no control of it draws.
        const listed = (id: string) => kindOf(id).in.map((port) => port.name).filter((name) => !faceInputs(kindOf(id)).has(name) && inputShown(id, name, kindOf(id)));
        for (const id of ['audio.sampler', 'audio.voice', 'audio.soundfont', 'audio.poly', 'audio.string', 'instrument.piano', 'instrument.drums']) expect(listed(id)).toEqual(['notes']);
        expect(listed('audio.recorder')).toEqual(['audio']);
        expect(listed('audio.in')).toEqual([]);
        for (const input of ['level', 'attack', 'bend', 'loop']) expect(faceInputs(kindOf('audio.sampler')).has(input)).toBe(true);
        expect(hiddenInputCount('audio.sampler')).toBe(16);
    });

    it('makes room for every socket a wire shows when it places a sampler', () => {
        const sampler = kindOf('audio.sampler');
        expect(hiddenInputCount('audio.sampler', ['zone1', 'root1', 'notes'])).toBe(14);
        const wires = sampler.in.map((port) => `wire lfo.value -> a.${port.name}`);
        const modelOf = (...more: string[]) => ({ kinds: new Map(KINDS.map((kind) => [kind.id, kind])), patch: docFromLines(['node lfo ctl.lfo', 'node a audio.sampler', ...wires, ...more]), layout: docFromLines([]) });
        const auto = new Map<string, { x: number; y: number }>();
        placeLoose(modelOf(), auto);
        // What comes later goes under everything: b starts below a's sockets and its panel.
        placeLoose(modelOf('node b audio.sampler'), auto);
        expect(auto.get('b')!.y - auto.get('a')!.y).toBeGreaterThan(32 * (sampler.in.length - faceInputs(sampler).size) + 200);
    });

    it('reads out no output the card already shows: the recorder\'s take, recording and length, the microphone\'s peak', () => {
        for (const output of ['take', 'recording', 'length']) expect(panelShows('audio.recorder', output)).toBe(true);
        expect(panelShows('audio.in', 'peak')).toBe(true);
        // The meter is the peak: the rms is a reading of its own, and stays.
        expect(panelShows('audio.in', 'rms')).toBe(false);
        expect(panelShows('audio.looper', 'state')).toBe(true);
    });
});

describe('the picker', () => {
    it.each(['audio.voice', 'audio.drums', 'instrument.flute'])('makes a %s another instrument, found by any name for it', async (kind) => {
        const { engine } = await served([`node v ${kind}`]);
        render(<CoreLivePanel kind={kind} node={node('v')} />);
        fireEvent.click(screen.getByRole('button', { name: /^v plays (Synth keys|Drums|Flute)/ }));
        // The one it is now, where it is one.
        expect(screen.queryAllByRole('option', { selected: true }).map((row) => row.textContent)).toEqual(kind === 'instrument.flute' ? ['Flute'] : []);
        fireEvent.change(screen.getByRole('combobox', { name: 'Search instruments' }), { target: { value: 'church' } });
        fireEvent.click(screen.getByRole('option', { name: 'Pipe organ' }));
        await settle();
        expect(engine.patch.nodes.get('v')!.kind).toBe('instrument.pipe-organ');
        expect(useHistoryStore.getState().cursor).toBe(1);
    });

    it('turns from one instrument to the next', async () => {
        const { engine } = await served(['node v instrument.piano']);
        render(<CoreLivePanel kind="instrument.piano" node={node('v')} />);
        fireEvent.click(screen.getByRole('button', { name: 'Piano: play Electric piano instead' }));
        await settle();
        expect(engine.patch.nodes.get('v')!.kind).toBe('instrument.electric-piano');
        fireEvent.click(screen.getByRole('button', { name: /: play Synth strings instead$/ }));
        await settle();
        expect(engine.patch.nodes.get('v')!.kind).toBe('instrument.synth-strings');
    });

    it('sets a SoundFont\'s bank and preset in one edit, and names what it plays', async () => {
        const { engine } = await served(['node sf audio.soundfont']);
        const { rerender } = render(<CoreLivePanel kind="audio.soundfont" node={node('sf')} />);
        fireEvent.click(screen.getByRole('button', { name: /^sf plays Acoustic Grand Piano/ }));
        fireEvent.click(screen.getByRole('option', { name: 'Cello' }));
        await settle();
        expect(set(engine, 'sf.preset')).toBe('42');
        expect(useHistoryStore.getState().cursor).toBe(1);
        rerender(<CoreLivePanel kind="audio.soundfont" node={node('sf')} />);
        expect(screen.getByRole('button', { name: /^sf plays Cello/ })).toBeTruthy();
        // The pictures are still there.
        expect(screen.getByRole('option', { selected: true }).textContent).toBe('Cello');
        fireEvent.click(screen.getByRole('option', { name: /Drum kit/ }));
        await settle();
        expect([set(engine, 'sf.bank'), set(engine, 'sf.preset')]).toEqual(['128', '0']);
        expect(useHistoryStore.getState().cursor).toBe(2);
    });

    it('brings the card close for the pictures, and lets them go with it', async () => {
        await served(['node v instrument.piano']);
        render(<CoreLivePanel kind="instrument.piano" node={node('v')} />);
        const picker = () => screen.getByRole('button', { name: /^v plays / });
        const close = () => useCanvasStore.getState().roomNodeId;
        fireEvent.click(picker());
        expect([close(), picker().getAttribute('aria-expanded'), document.activeElement]).toEqual(['v', 'true', screen.getByRole('combobox')]);
        act(() => useCanvasStore.getState().setOpenNode(null));
        expect(picker().getAttribute('aria-expanded')).toBe('false');
        // Another press on the name puts them away too.
        fireEvent.click(picker());
        fireEvent.click(picker());
        expect(screen.queryByRole('listbox')).toBeNull();
    });

    it('is gone through with the arrows, and one that is chosen by hand gives the keys back', async () => {
        const { engine } = await served(['node v instrument.piano']);
        render(<CoreLivePanel kind="instrument.piano" node={node('v')} />);
        fireEvent.click(screen.getByRole('button', { name: /^v plays Piano/ }));
        const search = screen.getByRole('combobox', { name: 'Search instruments' });
        const pointed = () => document.getElementById(search.getAttribute('aria-activedescendant')!)?.textContent;
        expect(pointed()).toBe('Piano');
        // One to the right, one row down.
        fireEvent.keyDown(search, { key: 'ArrowRight' });
        fireEvent.keyDown(search, { key: 'ArrowDown' });
        expect(pointed()).toBe(RECORDED[6]!.name);
        fireEvent.keyDown(search, { key: 'Enter' });
        await settle();
        expect(engine.patch.nodes.get('v')!.kind).toBe(RECORDED[6]!.kind);
        expect(document.activeElement).toBe(search);
        fireEvent.click(screen.getByRole('option', { name: 'Flute' }));
        await settle();
        expect(engine.patch.nodes.get('v')!.kind).toBe('instrument.flute');
        expect(document.activeElement).toBe(document.body);
    });

    it('keeps any bank and preset of a font of its own reachable by number in the fold, and names them on the button', async () => {
        await served(['node sf audio.soundfont bank=3 preset=7']);
        render(<CoreLivePanel kind="audio.soundfont" node={node('sf')} />);
        // Not a row of the picker: the button says the numbers.
        expect(screen.getByRole('button', { name: /^sf plays Bank 3, preset 7/ })).toBeTruthy();
        cleanup();
        const kind = kindOf('audio.soundfont');
        render(<CoreFace node={node('sf')} manifest={manifestForDynamic(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind))} kind={kind} />);
        const { face, fold } = dials();
        expect(face.some((name) => /bank|preset/i.test(name))).toBe(false);
        expect(fold.some((name) => name.includes('Bank'))).toBe(true);
        expect(fold.some((name) => name.includes('Preset'))).toBe(true);
    });

    it('names what the engine plays for a fractional or out-of-range number, as the kind reads it', async () => {
        // The font truncates (0.75 is preset 0) and the voice rounds and wraps (16.6 is family 1).
        expect(soundfontNumberOf(0.75, 127)).toBe(0);
        expect(soundfontNumberOf(300, 127)).toBe(127);
        expect(voiceFamilyOf(16.6)).toBe(1);
        expect(voiceFamilyOf(2.4)).toBe(2);
        await served(['node sf audio.soundfont preset=0.75', 'node v audio.voice family=16.6']);
        render(<><CoreLivePanel kind="audio.soundfont" node={node('sf')} /><CoreLivePanel kind="audio.voice" node={node('v')} /></>);
        expect(screen.getByRole('button', { name: /^sf plays Acoustic Grand Piano/ })).toBeTruthy();
        expect(screen.getByRole('button', { name: new RegExp(`^v plays ${VOICE_FAMILIES[1]}`) })).toBeTruthy();
    });

    it('hands focus back to its button after Escape', async () => {
        await served(['node sf audio.soundfont']);
        render(<CoreLivePanel kind="audio.soundfont" node={node('sf')} />);
        const picker = () => screen.getByRole('button', { name: /^sf plays / });
        fireEvent.click(picker());
        fireEvent.keyDown(screen.getByRole('combobox', { name: 'Search instruments' }), { key: 'Escape' });
        expect(picker().getAttribute('aria-expanded')).toBe('false');
        expect(document.activeElement).toBe(picker());
    });

    it('does not open while a wire drives either the bank or the preset', async () => {
        await served(['node sf audio.soundfont', 'node lfo ctl.lfo', 'wire lfo.value -> sf.bank']);
        render(<CoreLivePanel kind="audio.soundfont" node={node('sf')} />);
        const picker = screen.getByRole('button', { name: /^sf plays / }) as HTMLButtonElement;
        expect(picker.disabled).toBe(true);
        expect(hoverHint(picker)).toMatch(/bank is driven by lfo/);
    });
});

describe('the Recorder card on an audio.recorder', () => {
    it('fires start and stop, which are not edits, and keeps the gate as it is', async () => {
        const { engine } = await served(['node rec audio.recorder']);
        render(<CoreLivePanel kind="audio.recorder" node={node('rec')} />);
        fireEvent.click(screen.getByRole('button', { name: 'Record' }));
        await settle();
        expect(heard(engine, 'fire rec.')).toEqual(['fire rec.start']);
        say(engine, 'rec.recording', '1');
        say(engine, 'rec.length', '65.2');
        await settle();
        expect(screen.getByLabelText('rec take length').textContent).toBe('1:05');
        fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
        await settle();
        expect(heard(engine, 'fire rec.')).toEqual(['fire rec.start', 'fire rec.stop']);
        expect(set(engine, 'rec.gate')).toBeUndefined();
        expect(useHistoryStore.getState().cursor).toBe(0);
    });

    it('lists the takes the engine kept, each dragged out as its bytes', async () => {
        await served(['node rec audio.recorder']);
        act(() => useCoreLive.setState({ takes: { rec: [{ constant: `blob:${C}:rec.wav`, seconds: 3.4 }] } }));
        render(<CoreLivePanel kind="audio.recorder" node={node('rec')} />);
        const take = screen.getByText('Take 1').closest('[draggable="true"]') as HTMLElement;
        expect(take.textContent).toContain('0:03');
        const carried = new Map<string, string>();
        fireEvent.dragStart(take, { dataTransfer: { setData: (type: string, value: string) => carried.set(type, value), effectAllowed: '' } });
        expect([...carried.values()]).toEqual([`blob:${C}:rec.wav`]);
    });

    it('draws no second start, stop or gate on the generic face', async () => {
        await served(['node rec audio.recorder']);
        const kind = kindOf('audio.recorder');
        render(<CoreFace node={node('rec')} manifest={manifestForDynamic(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind))} kind={kind} />);
        expect(screen.queryByRole('button', { name: /fire (start|stop)/ })).toBeNull();
        expect(screen.queryByRole('slider', { name: /gate/i })).toBeNull();
        expect(screen.getByRole('slider', { name: /seconds/i })).toBeTruthy();
    });
});

describe('the Microphone card on an audio.in', () => {
    it('moves the engine to the input chosen on the node', async () => {
        const { engine } = await served(['node mic audio.in'], {
            devices: [
                `input ${printConst({ type: 'text', value: 'Built-in Mic' })} default=1 current=0 channels=1 rate=48000 rates=48000`,
                `input ${printConst({ type: 'text', value: 'USB Interface' })} default=0 current=0 channels=2 rate=48000 rates=48000`,
            ],
        });
        render(<CoreLivePanel kind="audio.in" node={node('mic')} />);
        await settle();
        fireEvent.click(screen.getByRole('combobox', { name: /mic input device/ }));
        fireEvent.click(screen.getByRole('option', { name: /USB Interface/ }));
        await settle();
        expect(heard(engine, 'audio input')).toEqual(['audio input "USB Interface"']);
    });

    it('shows the input the engine hears now, though the device list still marks another current', async () => {
        await served(['node mic audio.in'], {
            devices: [
                `input ${printConst({ type: 'text', value: 'Built-in Mic' })} default=yes current=yes channels=1 rate=48000 rates=48000`,
                `input ${printConst({ type: 'text', value: 'USB Interface' })} default=no current=no channels=2 rate=48000 rates=48000`,
            ],
        });
        render(<CoreLivePanel kind="audio.in" node={node('mic')} />);
        await settle();
        // The engine moved to the USB interface (from elsewhere): the list read before still marks the built-in mic.
        expect(useCoreAudioSettings.getState().inputs.find((device) => device.current)?.name).toBe('Built-in Mic');
        act(() => useCoreLive.setState({ input: { device: 'USB Interface', rate: 48000, channels: 2, latencyMs: 5, taken: 0, dropped: 0 }, audioKnown: true }));
        await settle();
        expect(screen.getByRole('combobox', { name: /mic input device/ }).textContent).toContain('USB Interface');
    });
});
