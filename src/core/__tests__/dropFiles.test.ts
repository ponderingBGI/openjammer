/**
 * Files dropped on the canvas (`dropFiles.ts`), on a fake engine: a file whose
 * add-on is on becomes its node at once; one whose add-on is not waits where it
 * was let go until the person says yes, or always; one nothing opens, one a
 * page cannot open and one refused say so on the spot and make nothing.
 */

import { midiBytes, track } from '../../song/__tests__/midiBytes';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const web = vi.hoisted(() => ({ on: false }));
vi.mock('../coreSwitch', async (original) => ({ ...(await original<typeof import('../coreSwitch')>()), inWebCore: () => web.on }));

const toasts = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('sonner', () => ({ toast: toasts }));

import { useCorePlugins } from '../corePlugins';
import { useCoreRuntime } from '../coreRuntime';
import type { CoreGraphBinding } from '../coreGraph';
import type { CoreAnswer } from '../CoreSession';
import type { CoreModel } from '../projection';
import { applyOp, docFromLines, parseOp, type Addon, type Kind } from '../protocol';
import { acceptAsk, dismissAsk, dropFiles, useAddonAsks } from '../dropFiles';
import { writeWav } from '../coreSamples';
import shipped from './fixtures/kinds.json';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
const ok: CoreAnswer = { ok: true, lines: [], reasons: [] };

const addon = (id: string, on: boolean, ending: string, into: string, more: Partial<Addon> = {}): Addon => ({
    id, title: id, says: id, on, start: false, stays: false, desktop: false, kinds: [into.slice(0, into.lastIndexOf('.'))], plugins: [], surface: null, needs: [],
    opens: [{ ending, into, like: null }], ...more,
});

function engine(answer: (line: string) => CoreAnswer = () => ok) {
    const addons = [
        addon('samples', true, '.wav', 'audio.sample.sample'),
        addon('pictures', false, '.png', 'picture.file.file'),
        addon('soundfonts', false, '.sf2', 'audio.soundfont.font'),
        addon('clap', false, '.clap', 'plugin.', { kinds: [], plugins: ['clap'] }),
        addon('synths', false, '.none', 'audio.saw.none'),
        addon('effects', false, '.none', 'audio.lowpass.none'),
        addon('comfyui', false, '.json', 'workflow', { desktop: true, opens: [{ ending: '.json', into: 'workflow', like: 'comfyui-workflow' }, { ending: '.png', into: 'workflow', like: 'comfyui-picture' }] }),
    ];
    let always = false;
    const kinds = new Map(KINDS);
    const doc = docFromLines([]);
    const edits: Array<{ lines: string[]; holder: unknown }> = [];
    const asked: string[] = [];
    const session = {
        kinds,
        scan: async () => {
            asked.push('scan');
            setTimeout(() => {
                kinds.set('clap.org.surge', { id: 'clap.org.surge', in: [], out: [], plugin: { format: 'clap' } } as unknown as Kind);
                useCorePlugins.setState({ scan: { running: false, result: null } });
            });
            return ok;
        },
        addons: async () => ({ addons, always }),
        keepBlob: async () => ok,
        loadKinds: async () => kinds.set('comfy.flux', { id: 'comfy.flux', in: [], out: [] } as unknown as Kind),
        request: async (line: string) => {
            asked.push(line);
            const said = answer(line);
            if (said.ok && line.startsWith('addon add ')) addons.find((a) => a.id === line.slice(10))!.on = true;
            if (line === 'addon always on') always = true;
            return line.startsWith('workflow add') && said === ok ? { ok: true, reasons: [], lines: [{ head: 'workflow', rest: 'comfy.flux' }] } : said;
        },
    };
    const model = (): CoreModel => ({ kinds, patch: doc, layout: docFromLines([]) });
    const applyEdit = async (build: (model: CoreModel, claimed: ReadonlySet<string>) => string[], _label: string, options: { holder: unknown }) => {
        const lines = build(model(), new Set());
        edits.push({ lines, holder: options.holder });
        for (const line of lines) {
            const op = line.startsWith('layout ') ? null : parseOp(line);
            if (op) applyOp(doc, op);
        }
        return { ok: true, undo: [], reasons: [], lines };
    };
    useCoreRuntime.setState({ binding: { session, model, applyEdit } as unknown as CoreGraphBinding });
    return { edits, asked };
}

const file = (name: string, body: BlobPart = 'bytes') => new File([body], name);
const wav = () => file('kick.wav', writeWav([new Float32Array([0, 0.5])], 48000).slice());
const flux = () => file('flux.json', '{"3": {"class_type": "KSampler", "inputs": {}}}');
const asks = () => useAddonAsks.getState().asks;
const AT = { x: 100, y: 50 };

beforeEach(() => {
    web.on = false;
    useAddonAsks.setState({ asks: [] });
});

describe('a file whose add-on is on', () => {
    it('becomes its node where it was let go, at that level, and nothing is asked', async () => {
        const { edits, asked } = engine();
        await dropFiles([wav()], AT, 'g');
        expect(edits).toEqual([{ holder: 'g', lines: [expect.stringMatching(/^node sample audio\.sample sample=blob:[0-9a-f]{64}:kick\.wav$/), 'layout node sample place x=100 y=50'] }]);
        expect(asks()).toEqual([]);
        expect(asked).toEqual([]);
    });
});

describe('a file whose add-on is not on', () => {
    it('waits where it was let go; yes adds the add-on and makes one step of the files together', async () => {
        const { edits, asked } = engine();
        await dropFiles([file('a.sf2'), file('B.SF2')], AT, null);
        expect(edits).toEqual([]);
        expect(asks()).toMatchObject([{ state: 'asking', at: AT, needs: [{ id: 'soundfonts' }] }]);
        await acceptAsk(asks()[0]!.id);
        expect(asked).toEqual(['addon add soundfonts']);
        expect(edits).toHaveLength(1);
        expect(edits[0]!.lines.filter((line) => line.startsWith('node '))).toHaveLength(2);
        expect(asks()).toEqual([]);
    });

    it('is let go of without a trace when the person says not now', async () => {
        const { edits, asked } = engine();
        await dropFiles([file('a.sf2')], AT, null);
        dismissAsk(asks()[0]!.id);
        await acceptAsk('ask-gone');
        expect([asks(), edits, asked]).toEqual([[], [], []]);
    });

    it('after always, the next file brings what it needs by itself', async () => {
        const { edits, asked } = engine();
        await dropFiles([file('a.sf2')], AT, null);
        await acceptAsk(asks()[0]!.id, true);
        await dropFiles([flux()], AT, null);
        expect(asks()).toEqual([]);
        expect(asked.filter((line) => line.startsWith('addon'))).toEqual(['addon add soundfonts', 'addon always on', 'addon add comfyui']);
        expect(edits[1]!.lines[0]).toBe('node flux comfy.flux');
    });

    it('says so when always was not kept, and takes the file all the same', async () => {
        const { edits } = engine((line) => (line === 'addon always on' ? { ok: false, lines: [], reasons: ['the disk is full'] } : ok));
        await dropFiles([file('a.sf2')], AT, null);
        await acceptAsk(asks()[0]!.id, true);
        expect(toasts.error).toHaveBeenCalledWith('the disk is full');
        expect(edits).toHaveLength(1);
    });

    it('leaves room for the nodes of the files that wait', async () => {
        const { edits } = engine();
        await dropFiles([file('a.sf2'), file('b.sf2'), wav()], AT, null);
        expect(edits[0]!.lines).toContain('layout node sample place x=100 y=610');
        await acceptAsk(asks()[0]!.id);
        expect(edits[1]!.lines.filter((line) => line.startsWith('layout ')).map((line) => / y=(\d+)/.exec(line)![1])).toEqual(['50', '330']);
    });

    it('says why on the spot when the engine refuses the add-on, and makes nothing', async () => {
        const { edits } = engine((line) => (line.startsWith('addon add') ? { ok: false, lines: [], reasons: ['this computer is locked'] } : ok));
        await dropFiles([file('a.sf2')], AT, null);
        await acceptAsk(asks()[0]!.id);
        expect(asks()).toMatchObject([{ state: 'failed', why: 'this computer is locked' }]);
        expect(edits).toEqual([]);
    });
});

/** A PNG file as ComfyUI writes one, as far as its chunks go. */
const made = (key = 'prompt') => {
    const chunk = (name: string, body: string) => [Uint8Array.of(0, 0, 0, body.length), `${name}${body}`, Uint8Array.of(0, 0, 0, 0)];
    return new File([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), ...chunk('IHDR', 'a'.repeat(13)), ...chunk('tEXt', `${key}\0{}`), ...chunk('IDAT', 'x')], 'fox_00001_.png');
};

describe('a picture ComfyUI made', () => {
    const start = async (answer?: (line: string) => CoreAnswer) => {
        const it = engine(answer);
        await useCoreRuntime.getState().binding!.session.request('addon add pictures');
        return it;
    };
    const nodes = (edits: Array<{ lines: string[] }>) => edits.flatMap(({ lines }) => lines.filter((line) => line.startsWith('node ')));

    it('is its workflow while ComfyUI is there, sent once', async () => {
        const { edits, asked } = await start();
        await useCoreRuntime.getState().binding!.session.request('addon add comfyui');
        await dropFiles([made(), made('workflow')], AT, null);
        expect(nodes(edits)).toEqual(['node flux comfy.flux', 'node flux2 comfy.flux']);
        expect(asked.filter((line) => line.startsWith('workflow add'))).toHaveLength(2);
    });

    it('is a picture without the add-on, with no question; with ComfyUI closed; and in a page', async () => {
        const closed = (line: string): CoreAnswer => (line.startsWith('workflow') ? { ok: false, lines: [], reasons: ['ComfyUI is not running'] } : ok);
        const { edits, asked } = await start(closed);
        await dropFiles([made()], AT, null);
        expect(asked.some((line) => line.startsWith('workflow'))).toBe(false);
        await useCoreRuntime.getState().binding!.session.request('addon add comfyui');
        await dropFiles([made(), made('parameters')], AT, null);
        expect(asked.filter((line) => line.startsWith('workflow'))).toHaveLength(1);
        expect(nodes(edits)).toEqual([1, 2, 3].map(() => expect.stringContaining('picture.file file=blob:')));
        web.on = true;
        await dropFiles([made()], AT, null);
        expect(nodes(edits)).toHaveLength(4);
        expect(nodes(edits)[3]).toContain('picture.file file=blob:');
        expect(asks()).toEqual([]);
        expect(asked.filter((line) => line.startsWith('workflow'))).toHaveLength(1);
    });
});

describe('a MIDI file', () => {
    it('goes into the song, its clip chosen, and is no card', async () => {
        const { edits } = engine();
        const song = new File([midiBytes([track([0, 0x90, 60, 64], [96, 0x80, 60, 0])]) as BlobPart], 'Tune.mid', { type: 'audio/midi' });
        await dropFiles([song], AT, null);
        const [made] = useArrangementStore.getState().arrangement!.tracks;
        expect(made!.name).toBe('Tune');
        expect(useEditingContextStore.getState().viewports.arrangement.selection.clipIds).toEqual(made!.clips.map(({ id }) => id));
        expect(edits).toEqual([]);
        expect(asks()).toEqual([]);
        useArrangementStore.getState().setArrangement(null);
    });
});

describe('a file that cannot be opened here', () => {
    it('says so: nothing opens it, or JSON that is no workflow', async () => {
        const { edits } = engine();
        await dropFiles([file('a.xyz'), file('notes.json', '{"a": 1}')], AT, null);
        expect(asks()).toMatchObject([{ state: 'unknown', files: [{ name: 'a.xyz' }, { name: 'notes.json' }] }]);
        expect(edits).toEqual([]);
    });

    it('in a page, points to the desktop app for a workflow, and takes a photo', async () => {
        web.on = true;
        const { asked } = engine();
        await dropFiles([file('boat.png'), flux()], AT, null);
        // The photo asks for its add-on, as anywhere.
        expect(asks().map((ask) => ask.state)).toEqual(['asking', 'desktop']);
        expect(asked).toEqual([]);
    });

    it('one that cannot be read is said by itself, and the others are made', async () => {
        const { edits } = engine();
        const gone = flux();
        gone.text = () => Promise.reject(new Error('gone'));
        await dropFiles([gone, wav()], AT, null);
        expect(edits).toHaveLength(1);
        expect(asks()).toMatchObject([{ state: 'unknown', files: [{ name: 'flux.json' }] }]);
    });

    it('says why where they were let go while the engine is away', async () => {
        engine();
        useCoreRuntime.getState().binding!.session.addons = async () => { throw new Error('not connected to the engine'); };
        await dropFiles([wav(), file('a.sf2')], AT, null);
        expect(asks()).toMatchObject([{ state: 'failed', at: AT, why: 'not connected to the engine' }, { state: 'failed', at: { x: 100, y: 330 } }]);
    });

    it('a file refused is said by itself, and the others are made', async () => {
        const { edits } = engine();
        const big = file('big.wav');
        Object.defineProperty(big, 'size', { value: 257 * 1024 * 1024 });
        await dropFiles([wav(), big], AT, null);
        expect(edits).toHaveLength(1);
        expect(asks()).toMatchObject([{ state: 'failed', files: [{ name: 'big.wav' }], why: 'larger than 256 MiB' }]);
    });
});

describe('a patch', () => {
    const SAW = 'node osc audio.saw freq=110\nnode lp audio.lowpass\nnode out audio.out\nwire osc.audio -> lp.audio\nwire lp.audio -> out.audio\n';

    it('asks once for all it needs, then stands wired beside what is there', async () => {
        const { edits, asked } = engine();
        await dropFiles([file('wah.oj', SAW), file('wah.oj.layout', 'node osc place x=10 y=0\nnode lp place x=300 y=40\nnode out place x=600 y=0\n')], AT, null);
        expect(asks()).toMatchObject([{ state: 'asking', files: [{ name: 'wah.oj' }], needs: [{ id: 'synths' }, { id: 'effects' }] }]);
        await acceptAsk(asks()[0]!.id);
        expect(asked).toEqual(['addon add synths', 'addon add effects']);
        expect(edits.map(({ lines }) => lines)).toEqual([[
            'node osc audio.saw freq=110', 'layout node osc place x=100 y=50',
            'node lp audio.lowpass', 'layout node lp place x=390 y=90',
            'node out audio.out', 'layout node out place x=690 y=50',
            'wire osc.audio -> lp.audio', 'wire lp.audio -> out.audio',
        ]]);
        expect(asks()).toEqual([]);
        // Again: the add-ons are there, so nothing is asked, and the names are free ones.
        await dropFiles([file('wah.oj', SAW)], AT, null);
        expect(edits[1]!.lines).toEqual(expect.arrayContaining(['node osc2 audio.saw freq=110', 'wire osc2.audio -> lp2.audio']));
    });

    it('with a node nothing here has says which, and makes nothing', async () => {
        const { edits } = engine();
        await dropFiles([file('odd.oj', 'node a my.thing\nnode g group.4\n')], AT, null);
        expect(asks()).toMatchObject([{ state: 'failed', why: 'it needs my.thing, group.4' }]);
        expect(edits).toEqual([]);
    });

    it('with a plugin adds its format and looks for it first, and says which is not on this computer', async () => {
        const { edits, asked } = engine();
        await dropFiles([file('surge.oj', 'node s clap.org.surge\n')], AT, null);
        expect(asks()).toMatchObject([{ state: 'asking', needs: [{ id: 'clap' }] }]);
        await acceptAsk(asks()[0]!.id);
        expect(asked).toEqual(['addon add clap', 'scan']);
        expect(edits[0]!.lines[0]).toBe('node s clap.org.surge');
        await dropFiles([file('vital.oj', 'node v clap.audio.vital\nnode s clap.org.surge\n')], AT, null);
        expect(asks()).toMatchObject([{ state: 'failed', why: 'it needs clap.audio.vital' }]);
        expect(edits).toHaveLength(1);
    });

    it('with a place in its layout that is no number still leaves the file beside it one', async () => {
        const { edits } = engine();
        await dropFiles([file('wah.oj', SAW), file('wah.oj.layout', 'node osc place x=10 y=oops\nnode out place x=600 y=0\n'), wav()], AT, null);
        expect(edits[0]!.lines).toContain('layout node sample place x=100 y=330');
    });

    it('that is none, only named so, is a file nothing opens', async () => {
        engine();
        await dropFiles([file('kind.oj', 'kind audio.thing\nin audio stream audio\n'), file('empty.oj', '')], AT, null);
        expect(asks()).toMatchObject([{ state: 'unknown', files: [{ name: 'kind.oj' }, { name: 'empty.oj' }] }]);
    });

    it('leaves the tracks of its song behind', async () => {
        const { edits } = engine();
        await dropFiles([file('song.oj', 'node bass timeline.track\nnode out audio.out\nwire bass.audio -> out.audio\n')], AT, null);
        expect(edits[0]!.lines.map((line) => line.split(' ').slice(0, 3).join(' '))).toEqual(['node out audio.out', 'layout node out']);
    });
});
