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
 * - the voice picker writes a voice's `family` or a font's `bank` and `preset`;
 * - the Recorder fires `start` and `stop` (not edits) and lists its takes;
 * - the Microphone's meter reads `peak` and its device moves the engine's input.
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CoreFace } from '../../components/Nodes/CoreFace';
import { CoreLivePanel } from '../../components/Nodes/CoreLiveFaces';
import { manifestForDynamic } from '../../engine/manifest';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { attachCoreGraph, type CoreGraphBinding } from '../coreGraph';
import { useCoreLive } from '../coreLiveStore';
import { _resetCoreAudioSettings } from '../coreAudioSettings';
import { useCoreRuntime } from '../coreRuntime';
import { CoreSession } from '../CoreSession';
import { _resetCoreModeForTests } from '../coreSwitch';
import { CoreValueHub } from '../coreValues';
import { getBindingSets } from '../../keymap/registry';
import { panelShows } from '../liveFaces';
import { CORE_PLUGIN_PREFIX, genericDefinition } from '../projection';
import { printConst, type Kind } from '../protocol';
import { hiddenInputCount, inputShown } from '../shownInputs';
import { FakeEngine } from './fakeEngine';
import shipped from './fixtures/kinds.json';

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
    _resetCoreModeForTests(true);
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
    binding?.detach();
    binding = null;
    session?.close();
    session = null;
    useHistoryStore.getState().clear();
    useCoreRuntime.setState({ hub: null, binding: null, status: 'idle' });
    useCoreLive.setState({ takes: {}, input: null, audioKnown: false, missing: new Map() });
    _resetCoreAudioSettings();
    _resetCoreModeForTests();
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
        const slot = document.querySelector('[data-sample-state]') as HTMLElement;
        const data = { types: ['application/x-openjammer-blob'], getData: (type: string) => (type === 'application/x-openjammer-blob' ? `blob:${B}:kick.wav` : ''), files: [] };
        // The drag type the canvas and the library use.
        const { BLOB_DRAG_TYPE } = await import('../nodeKeys');
        data.types = [BLOB_DRAG_TYPE];
        data.getData = (type: string) => (type === BLOB_DRAG_TYPE ? `blob:${B}:kick.wav` : '');
        fireEvent.drop(slot, { dataTransfer: data });
        await settle();
        expect(set(engine, 'smp.zone1')).toBe(`blob:${B}:kick.wav`);
        rerender(<CoreLivePanel kind="audio.sampler" node={node('smp')} />);
        fireEvent.click(screen.getByRole('button', { name: 'Remove kick.wav' }));
        await settle();
        expect(heard(engine, 'unset smp.zone1')).toHaveLength(1);
        expect(set(engine, 'smp.zone1')).toBeUndefined();
    });

    it('chooses a sample from what the project keeps (blobs), WAV files only', async () => {
        const { engine } = await served(['node smp audio.sampler'], {
            blobs: [
                `stored ${B} 1000 here "kick.wav" -`,
                `stored ${C} 1000 here "font.sf2" -`,
                `stored ${A} 0 missing "gone.wav" -`,
            ],
        });
        render(<CoreLivePanel kind="audio.sampler" node={node('smp')} />);
        fireEvent.click(screen.getByRole('button', { name: 'Library…' }));
        await settle();
        const menu = screen.getByRole('menu', { name: 'Samples in the library' });
        expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['kick.wav']);
        fireEvent.click(within(menu).getByRole('menuitem', { name: 'kick.wav' }));
        await settle();
        expect(set(engine, 'smp.zone1')).toBe(`blob:${B}:kick.wav`);
    });

    it('lists more zones, maps each key to the nearest root, and offers the next free zone', async () => {
        await served([`node smp audio.sampler zone1=blob:${A}:low.wav root1=48 zone2=blob:${B}:high.wav root2=72`]);
        render(<CoreLivePanel kind="audio.sampler" node={node('smp')} />);
        expect(screen.getByLabelText('Zone 2: high.wav')).toBeTruthy();
        const zoneAt = (key: number) => document.querySelector(`[data-map-key="${key}"]`)!.getAttribute('data-map-zone');
        expect(zoneAt(48)).toBe('1');
        // 60 is as near 48 as 72: the lower root plays it, as the kind chooses.
        expect(zoneAt(60)).toBe('1');
        expect(zoneAt(61)).toBe('2');
        expect(zoneAt(84)).toBe('2');
        expect(screen.getByRole('button', { name: '+ Add a zone…' })).toBeTruthy();
        expect(document.querySelector('[data-core-blob-input="smp.zone3"]')).not.toBeNull();
    });

    it('turns gain and the envelope as edits, and a driven dial does not turn', async () => {
        await served(['node smp audio.sampler level=1', 'node lfo ctl.lfo', 'wire lfo.value -> smp.release']);
        render(<CoreLivePanel kind="audio.sampler" node={node('smp')} />);
        const gain = screen.getByRole('slider', { name: /GAIN/ });
        expect(gain.getAttribute('aria-valuenow')).toBe('1');
        expect(screen.getByRole('slider', { name: /RELEASE/ }).getAttribute('aria-disabled')).toBe('true');
    });

    it('leaves no second dial or well below for what the card draws, and folds the rarely turned dials under More', async () => {
        await served(['node smp audio.sampler loop=1 bend=0.5']);
        const kind = kindOf('audio.sampler');
        render(<CoreFace node={node('smp')} manifest={manifestForDynamic(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind))} kind={kind} />);
        const names = () => screen.queryAllByRole('slider').map((slider) => slider.getAttribute('aria-label') ?? slider.textContent ?? '');
        for (const drawn of ['root1', 'level', 'attack', 'release', 'transpose', 'loop']) expect(names().some((name) => name.includes(drawn))).toBe(false);
        expect(document.querySelectorAll('[data-core-blob]')).toHaveLength(0);
        // Closed at first, and it says how many are not at their default.
        const more = screen.getByRole('button', { name: /More · 2 changed/ });
        expect(more.getAttribute('aria-expanded')).toBe('false');
        fireEvent.click(more);
        for (const folded of ['loop', 'loop_start', 'loop_end', 'pedal', 'bend', 'range', 'transpose']) expect(names().some((name) => name.includes(folded))).toBe(true);
        expect(names().some((name) => name.includes('attack'))).toBe(false);
    });

    it('shows only the notes socket, the rest once wired or while a wire is dragged', () => {
        const read = () => undefined;
        expect(inputShown('audio.sampler', 'smp', 'notes', read)).toBe(true);
        for (const input of ['zone1', 'root1', 'zone2', 'level', 'attack', 'loop', 'transpose']) expect(inputShown('audio.sampler', 'smp', input, read)).toBe(false);
        expect(inputShown('audio.voice', 'v', 'notes', read)).toBe(true);
        for (const input of ['family', 'transpose', 'attack', 'decay', 'sustain', 'release', 'pedal', 'bend', 'range', 'level']) expect(inputShown('audio.voice', 'v', input, read)).toBe(false);
        expect(inputShown('audio.soundfont', 'sf', 'preset', read)).toBe(false);
        expect(inputShown('audio.recorder', 'rec', 'audio', read)).toBe(true);
        for (const input of ['start', 'stop', 'gate', 'seconds']) expect(inputShown('audio.recorder', 'rec', input, read)).toBe(false);
        expect(inputShown('audio.in', 'mic', 'channel', read)).toBe(false);
        expect(hiddenInputCount('audio.sampler')).toBe(28);
    });

    it('reads out no output the card already shows: the recorder\'s take, recording and length, the microphone\'s level', () => {
        for (const output of ['take', 'recording', 'length']) expect(panelShows('audio.recorder', output)).toBe(true);
        for (const output of ['peak', 'rms']) expect(panelShows('audio.in', output)).toBe(true);
        expect(panelShows('audio.looper', 'state')).toBe(false);
    });
});

describe('the voice picker', () => {
    it('sets a voice\'s family from a catalogue instrument found by its name', async () => {
        const { engine } = await served(['node v audio.voice']);
        render(<CoreLivePanel kind="audio.voice" node={node('v')} />);
        fireEvent.click(screen.getByRole('button', { name: /^v plays Keys/ }));
        fireEvent.change(screen.getByRole('textbox', { name: 'Search instruments' }), { target: { value: 'church' } });
        const row = screen.getByRole('menuitem', { name: /Church Organ/ });
        expect(row.textContent).toContain('Organ');
        fireEvent.click(row);
        await settle();
        expect(set(engine, 'v.family')).toBe('3');
        expect(useHistoryStore.getState().cursor).toBe(1);
    });

    it('sets a SoundFont\'s bank and preset in one edit, and names what it plays', async () => {
        const { engine } = await served(['node sf audio.soundfont']);
        const { rerender } = render(<CoreLivePanel kind="audio.soundfont" node={node('sf')} />);
        fireEvent.click(screen.getByRole('button', { name: /^sf plays Acoustic Grand Piano/ }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Cello' }));
        await settle();
        expect(set(engine, 'sf.preset')).toBe('42');
        expect(useHistoryStore.getState().cursor).toBe(1);
        rerender(<CoreLivePanel kind="audio.soundfont" node={node('sf')} />);
        expect(screen.getByRole('button', { name: /^sf plays Cello/ })).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: /^sf plays Cello/ }));
        fireEvent.click(screen.getByRole('menuitem', { name: /Drum kit/ }));
        await settle();
        expect([set(engine, 'sf.bank'), set(engine, 'sf.preset')]).toEqual(['128', '0']);
        expect(useHistoryStore.getState().cursor).toBe(2);
    });

    it('gives the canvas its keys back once a press or the focus goes elsewhere', async () => {
        await served(['node v audio.voice']);
        const modal = () => getBindingSets().filter((set) => set.scope === 'modal').length;
        render(<><CoreLivePanel kind="audio.voice" node={node('v')} /><button type="button">elsewhere</button></>);
        const picker = () => screen.getByRole('button', { name: /^v plays / });
        // A press on the canvas: closed, and no modal set keeps undo and the transport from their keys.
        fireEvent.click(picker());
        expect(picker().getAttribute('aria-expanded')).toBe('true');
        expect(modal()).toBe(1);
        fireEvent.pointerDown(document.body);
        expect(picker().getAttribute('aria-expanded')).toBe('false');
        expect(modal()).toBe(0);
        // A press inside it keeps it open.
        fireEvent.click(picker());
        fireEvent.pointerDown(screen.getByRole('textbox', { name: 'Search instruments' }));
        expect(picker().getAttribute('aria-expanded')).toBe('true');
        // Focus that leaves it closes it too.
        const search = screen.getByRole('textbox', { name: 'Search instruments' });
        fireEvent.blur(search, { relatedTarget: screen.getByRole('button', { name: 'elsewhere' }) });
        expect(picker().getAttribute('aria-expanded')).toBe('false');
        expect(modal()).toBe(0);
    });

    it('keeps any bank and preset of a font of its own reachable by number under More, and names them on the button', async () => {
        await served(['node sf audio.soundfont bank=3 preset=7']);
        render(<CoreLivePanel kind="audio.soundfont" node={node('sf')} />);
        // Not a row of the picker: the button says the numbers.
        expect(screen.getByRole('button', { name: /^sf plays Bank 3, preset 7/ })).toBeTruthy();
        cleanup();
        const kind = kindOf('audio.soundfont');
        render(<CoreFace node={node('sf')} manifest={manifestForDynamic(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind))} kind={kind} />);
        const names = () => screen.queryAllByRole('slider').map((slider) => slider.getAttribute('aria-label') ?? slider.textContent ?? '');
        expect(names().some((name) => /bank|preset/.test(name))).toBe(false);
        const more = screen.getByRole('button', { name: /More · 2 changed/ });
        expect(more.getAttribute('title')).toMatch(/General MIDI/);
        fireEvent.click(more);
        expect(names().some((name) => name.includes('bank'))).toBe(true);
        expect(names().some((name) => name.includes('preset'))).toBe(true);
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
        expect(screen.queryByRole('slider', { name: /gate/ })).toBeNull();
        expect(screen.getByRole('slider', { name: /seconds/ })).toBeTruthy();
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
});
