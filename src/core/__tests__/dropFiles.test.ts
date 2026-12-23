/**
 * Files dropped on the canvas (`dropFiles.ts`), on a fake engine: a file whose
 * add-on is on, or came with the app, becomes its node at once; one whose add-on
 * works with another program waits where it was let go until the person says
 * yes, or always; one nothing opens, one a
 * page cannot open and one refused say so on the spot and make nothing. A plugin
 * is installed by the desktop app, here one that answers as told.
 */

import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const web = vi.hoisted(() => ({ on: false }));
vi.mock('../coreSwitch', async (original) => ({ ...(await original<typeof import('../coreSwitch')>()), inWebCore: () => web.on }));

const toasts = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('sonner', () => ({ toast: toasts }));

import type { GraphNode } from '../../engine/types';
import { getNodeDimensions, useGraphStore } from '../../store/graphStore';
import { useCorePlugins } from '../corePlugins';
import { useCoreRuntime } from '../coreRuntime';
import type { CoreGraphBinding } from '../coreGraph';
import type { CoreAnswer } from '../CoreSession';
import type { CoreModel } from '../projection';
import { applyOp, docFromLines, parseOp, type Addon, type Kind } from '../protocol';
import { dismissAsk, useAddonAsks } from '../addonAsks';
import { acceptAsk, dropFiles } from '../dropFiles';
import { packed, pluginsIn } from '../dropPlugin';
import { useMorePlugins } from '../morePlugins';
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
        addon('words', true, '.lrc', 'text.lyrics.lyrics'),
        addon('soundfonts', false, '.sf2', 'audio.soundfont.font'),
        addon('clap', false, '.clap', 'plugin', { desktop: true, kinds: [], plugins: ['clap'] }),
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
            if (said.ok && line.startsWith('addon remove ')) addons.find((a) => a.id === line.slice(13))!.on = false;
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

    it('is heard: sounds go to the speaker, beside what plays there and one another', async () => {
        const { edits } = engine();
        const { binding } = useCoreRuntime.getState();
        for (const line of ['node synth audio.poly', 'node out audio.out', 'wire synth.audio -> out.audio']) applyOp(binding!.model().patch, parseOp(line)!);
        const long = () => file('song.wav', writeWav([new Float32Array(7 * 8000)], 8000).slice());
        await dropFiles([long(), long()], AT, null);
        expect(edits[0]!.lines.filter((line) => /^(un)?wire |^node mix/.test(line))).toEqual([
            'unwire out.audio', 'node mix audio.mix', 'wire synth.audio -> mix.a', 'wire sample.audio -> mix.b', 'wire mix.audio -> out.audio',
            'unwire out.audio', 'node mix2 audio.mix', 'wire mix.audio -> mix2.a', 'wire sample2.audio -> mix2.b', 'wire mix2.audio -> out.audio',
        ]);
    });

    it('is a pad beside the others when it is short, and leaves the keyboard to what it plays', async () => {
        const { edits } = engine();
        const { binding } = useCoreRuntime.getState();
        for (const line of ['node keys keys.in', 'node synth audio.poly', 'node out audio.out', 'wire keys.notes -> synth.notes', 'wire synth.audio -> out.audio']) applyOp(binding!.model().patch, parseOp(line)!);
        await dropFiles([wav(), wav()], AT, null);
        expect(edits).toHaveLength(1);
        expect(edits[0]!.lines.filter((line) => /^(un)?wire |^node /.test(line))).toEqual([
            expect.stringMatching(/^node sampler audio\.sampler zone1=blob:.*root2=62/), 'unwire out.audio', 'node mix audio.mix', 'wire synth.audio -> mix.a', 'wire sampler.audio -> mix.b', 'wire mix.audio -> out.audio',
        ]);
    });

    it('is one more pad on a card of pads, at the level that shows', async () => {
        const { edits } = engine();
        applyOp(useCoreRuntime.getState().binding!.model().patch, parseOp('node hits audio.sampler pedal=1 zone1=blob:a root1=60')!);
        await dropFiles([wav(), wav()], AT, 'g', { card: 'g/hits' });
        expect(edits).toEqual([{ holder: 'g', lines: [
            expect.stringMatching(/^set hits\.zone2 blob:[0-9a-f]{64}:kick\.wav$/), 'set hits.root2 62', expect.stringMatching(/^set hits\.zone3 blob:/), 'set hits.root3 64',
        ] }]);
    });

    it('is played by the keyboard when that plays nothing yet, and still heard to its end', async () => {
        const { edits } = engine();
        const { binding } = useCoreRuntime.getState();
        for (const line of ['node keys keys.in', 'node out audio.out']) applyOp(binding!.model().patch, parseOp(line)!);
        await dropFiles([wav(), wav()], AT, null);
        const wires = edits[0]!.lines.filter((line) => line.startsWith('wire '));
        expect(wires).toContain('wire keys.notes -> sampler.notes');
        expect(wires.join()).not.toContain('sampler.pedal');
    });
});

describe('a file of text', () => {
    it('is written into the node that takes it', async () => {
        const { edits } = engine();
        await dropFiles([new File(['\uFEFF[00:01.00]Say "hi"\r\n[00:03.50]again\r\n'], 'song.lrc')], AT, null);
        expect(edits[0]!.lines[0]).toBe('node lyrics text.lyrics lyrics="[00:01.00]Say \\"hi\\"\\n[00:03.50]again"');
    });
});

describe('a file whose add-on is not on', () => {
    it('brings what came with the app without a question, as one step of the files together', async () => {
        const { edits, asked } = engine();
        await dropFiles([file('a.sf2'), file('B.SF2')], AT, null);
        expect(asks()).toEqual([]);
        expect(asked).toEqual(['addon add soundfonts']);
        expect(edits).toHaveLength(1);
        expect(edits[0]!.lines.filter((line) => line.startsWith('node '))).toHaveLength(2);
    });

    it('waits where it was let go when that works with another program, until the person says yes', async () => {
        const { edits, asked } = engine();
        await dropFiles([flux()], AT, null);
        expect(asked).toEqual([]);
        expect(asks()).toMatchObject([{ state: 'asking', at: AT, needs: [{ id: 'comfyui' }] }]);
        await acceptAsk(asks()[0]!.id);
        expect(asked[0]).toBe('addon add comfyui');
        expect(edits[0]!.lines[0]).toBe('node flux comfy.flux');
        expect(asks()).toEqual([]);
    });

    it('is let go of without a trace when the person says not now', async () => {
        const { edits, asked } = engine();
        await dropFiles([flux()], AT, null);
        dismissAsk(asks()[0]!.id);
        await acceptAsk('ask-gone');
        expect([asks(), edits, asked]).toEqual([[], [], []]);
    });

    it('after always, the next one brings what it needs by itself', async () => {
        const { edits, asked } = engine();
        await dropFiles([flux()], AT, null);
        await acceptAsk(asks()[0]!.id, true);
        await useCoreRuntime.getState().binding!.session.request('addon remove comfyui');
        await dropFiles([flux()], AT, null);
        expect(asks()).toEqual([]);
        expect(asked.filter((line) => line.startsWith('addon'))).toEqual(['addon add comfyui', 'addon always on', 'addon remove comfyui', 'addon add comfyui']);
        expect(edits).toHaveLength(2);
    });

    it('says so when always was not kept, and takes the file all the same', async () => {
        const { edits } = engine((line) => (line === 'addon always on' ? { ok: false, lines: [], reasons: ['the disk is full'] } : ok));
        await dropFiles([flux()], AT, null);
        await acceptAsk(asks()[0]!.id, true);
        expect(toasts.error).toHaveBeenCalledWith('the disk is full');
        expect(edits).toHaveLength(1);
    });

    it('leaves room for the node of the file that waits', async () => {
        const { edits } = engine();
        await dropFiles([flux(), wav()], AT, null);
        expect(edits[0]!.lines).toContain('layout node sample place x=100 y=330');
        await acceptAsk(asks()[0]!.id);
        expect(edits[1]!.lines).toContain('layout node flux place x=100 y=50');
    });

    it('says why on the spot when the engine refuses the add-on, and makes nothing', async () => {
        const { edits } = engine((line) => (line.startsWith('addon add') ? { ok: false, lines: [], reasons: ['this computer is locked'] } : ok));
        await dropFiles([file('a.sf2')], AT, null);
        expect(asks()).toMatchObject([{ state: 'failed', why: 'this computer is locked' }]);
        dismissAsk(asks()[0]!.id);
        await dropFiles([flux()], AT, null);
        await acceptAsk(asks()[0]!.id);
        expect(asks()).toMatchObject([{ state: 'failed', why: 'this computer is locked' }]);
        expect(edits).toEqual([]);
    });
});

describe('a card that came in where a file is let go', () => {
    afterEach(() => useGraphStore.setState({ nodes: new Map() }));

    it('stays in sight: the new one stands beside or under it', async () => {
        const { edits } = engine();
        useGraphStore.setState({ nodes: new Map([['synth', { id: 'synth', type: 'core', category: 'instruments', position: { x: 90, y: 60 }, data: {}, ports: [], parentId: null, childIds: [] } as unknown as GraphNode]]) });
        await dropFiles([wav()], AT, null);
        const [, x, y] = / x=(\S+) y=(\S+)/.exec(edits[0]!.lines.find((line) => line.startsWith('layout node sample '))!)!.map(Number);
        const { width, height } = getNodeDimensions(useGraphStore.getState().nodes.get('synth')!);
        expect(x! >= 90 + width || y! >= 60 + height).toBe(true);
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

describe('a file that cannot be opened here', () => {
    it('says so: nothing opens it, or JSON that is no workflow', async () => {
        const { edits } = engine();
        await dropFiles([file('a.xyz'), file('notes.json', '{"a": 1}')], AT, null);
        expect(asks()).toMatchObject([{ state: 'unknown', names: ['a.xyz', 'notes.json'] }]);
        expect(edits).toEqual([]);
    });

    it('in a page, points to the desktop app for a workflow, and takes a photo', async () => {
        web.on = true;
        const { edits, asked } = engine();
        await dropFiles([made(), flux()], AT, null);
        expect(asks()).toMatchObject([{ state: 'desktop', names: ['flux.json'] }]);
        expect(asked).toEqual(['addon add pictures']);
        expect(edits[0]!.lines[0]).toMatch(/^node \S+ picture\.file file=blob:/);
    });

    it('one that cannot be read is said by itself, and the others are made', async () => {
        const { edits } = engine();
        const gone = flux();
        gone.text = () => Promise.reject(new Error('gone'));
        await dropFiles([gone, wav()], AT, null);
        expect(edits).toHaveLength(1);
        expect(asks()).toMatchObject([{ state: 'unknown', names: ['flux.json'] }]);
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
        expect(asks()).toMatchObject([{ state: 'failed', names: ['big.wav'], why: 'larger than 256 MiB' }]);
    });
});

describe('a patch', () => {
    const SAW = 'node osc audio.saw freq=110\nnode lp audio.lowpass\nnode out audio.out\nwire osc.audio -> lp.audio\nwire lp.audio -> out.audio\n';

    it('brings all it needs, then stands wired beside what is there', async () => {
        const { edits, asked } = engine();
        await dropFiles([file('wah.oj', SAW), file('wah.oj.layout', 'node osc place x=10 y=0\nnode lp place x=300 y=40\nnode out place x=600 y=0\n')], AT, null);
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
        await dropFiles([file('odd.oj', 'node a my.thing\nnode b your.thing\n')], AT, null);
        expect(asks()).toMatchObject([{ state: 'failed', why: 'it needs my.thing, your.thing' }]);
        expect(edits).toEqual([]);
    });

    it('without the groups it is made of asks for its folder, also when a group of that name is here', async () => {
        const { edits } = engine();
        (useCoreRuntime.getState().binding!.session.kinds as Map<string, Kind>).set('group.1', { id: 'group.1', in: [], out: [] } as unknown as Kind);
        await dropFiles([file('beat.oj', 'node drums group.1\nnode out audio.out\nwire drums.audio -> out.audio\n')], AT, null);
        expect(asks()).toMatchObject([{ state: 'failed', why: expect.stringContaining('folder') }]);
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
        expect(edits[1]!.lines).toContain('layout node sample place x=100 y=330');
    });

    it('that is none, only named so, is a file nothing opens', async () => {
        engine();
        await dropFiles([file('kind.oj', 'kind audio.thing\nin audio stream audio\n'), file('empty.oj', '')], AT, null);
        expect(asks()).toMatchObject([{ state: 'unknown', names: ['kind.oj', 'empty.oj'] }]);
    });

    it('leaves the tracks of its song behind', async () => {
        const { edits } = engine();
        await dropFiles([file('song.oj', 'node bass timeline.track\nnode out audio.out\nwire bass.audio -> out.audio\n')], AT, null);
        expect(edits[0]!.lines.map((line) => line.split(' ').slice(0, 3).join(' '))).toEqual(['node out audio.out', 'layout node out']);
    });
});

describe('a plugin', () => {
    const at = (path: string, body: BlobPart = 'bytes') => ({ path, file: file(path.split('/').pop()!, body) });
    /** The desktop app, which answers for the person. */
    const app = (answer: (sent: Uint8Array) => unknown) => {
        const invoke = vi.fn(async (_command: string, sent: Uint8Array) => answer(sent));
        vi.stubGlobal('__TAURI__', { core: { invoke }, event: { listen: async () => () => {} } });
        return invoke;
    };
    afterEach(() => vi.unstubAllGlobals());

    it('is installed by the app with its format, then stands where it was let go; the page asks nothing', async () => {
        const { edits, asked } = engine();
        const invoke = app(() => {
            expect(asks()).toMatchObject([{ state: 'adding', at: AT, needs: [], names: ['Surge.clap'] }]);
            return { kinds: ['clap.org.surge'], refused: [] };
        });
        await dropFiles([file('Surge.clap')], AT, null);
        expect(invoke).toHaveBeenCalledExactlyOnceWith('core_install_plugins', expect.any(Uint8Array));
        expect(asked).toEqual(['addon add clap', 'scan']);
        expect(edits).toEqual([{ holder: null, lines: [expect.stringMatching(/^node \S+ clap\.org\.surge$/), expect.stringMatching(/place x=100 y=50$/)] }]);
        expect(asks()).toEqual([]);
    });

    it('is not there after a no, and nothing is said', async () => {
        const { edits, asked } = engine();
        app(() => ({ kinds: [], refused: [] }));
        await dropFiles([file('Surge.clap')], AT, null);
        expect([asks(), edits, asked]).toEqual([[], [], []]);
    });

    it('that a patch lacks and the app can fetch is fetched, and then the patch lands; after a no it says what it lacks, by name', async () => {
        const { edits } = engine();
        useMorePlugins.setState({ offered: [{ id: 'surge/surge', name: 'Surge', by: 'Surge Synth Team', words: [] }] });
        const kinds = useCoreRuntime.getState().binding!.session.kinds as Map<string, Kind>;
        // The look finds nothing until it was fetched.
        let here = false;
        useCoreRuntime.getState().binding!.session.scan = (async () => {
            if (here) kinds.set('clap.org.surge', { id: 'clap.org.surge', in: [], out: [], plugin: { format: 'clap', name: 'Surge', installed: true } } as unknown as Kind);
            useCorePlugins.setState({ scan: { running: false, result: null } });
            return { ok: true, reasons: [], lines: [] };
        }) as never;
        const invoke = app(() => ({ kinds: here ? ['clap.org.surge'] : [], refused: [] }));
        const song = () => file('pad.oj', 'node s clap.org.surge\nnode out audio.out\n');
        await dropFiles([song()], AT, null);
        await acceptAsk(asks()[0]!.id);
        expect(invoke).toHaveBeenLastCalledWith('core_fetch_plugin', { id: 'surge/surge' });
        expect(asks()).toMatchObject([{ state: 'failed', names: ['pad.oj'], why: 'it needs Surge' }]);
        expect(edits).toEqual([]);
        here = true;
        useAddonAsks.setState({ asks: [] });
        await dropFiles([song()], AT, null);
        expect(edits[0]!.lines[0]).toBe('node s clap.org.surge');
        expect(asks()).toEqual([]);
        useMorePlugins.setState({ offered: [] });
    });

    it('that does not load says why where it was let go', async () => {
        const { edits, asked } = engine();
        app(() => Promise.reject('it does not load on this computer\nplugin load failed: /tmp/x'));
        await dropFiles([file('Surge.clap')], AT, null);
        expect(asks()).toMatchObject([{ state: 'failed', at: AT, why: 'it does not load on this computer' }]);
        expect([edits, asked]).toEqual([[], []]);
    });

    it('with many in one file lets the person pick among them there', async () => {
        const { edits } = engine();
        const kinds = useCoreRuntime.getState().binding!.session.kinds as Map<string, Kind>;
        for (const id of ['clap.a', 'clap.b']) kinds.set(id, { id, in: [], out: [], plugin: { format: 'clap', vendor: 'LSP' } } as unknown as Kind);
        app(() => ({ kinds: ['clap.a', 'clap.b'], refused: [] }));
        const heard = vi.fn();
        window.addEventListener('openjammer:ask', heard, { once: true });
        await dropFiles([file('lsp.clap')], AT, null);
        expect(heard.mock.calls[0]![0].detail).toEqual({ at: AT, words: 'LSP' });
        expect(edits).toEqual([]);
    });

    it('let go on a cable goes into it, when sound runs through both', async () => {
        const { edits } = engine();
        const binding = useCoreRuntime.getState().binding!;
        const insertKind = vi.fn(async () => 'hall');
        Object.assign(binding, { insertKind });
        const kinds = binding.session.kinds as Map<string, Kind>;
        kinds.set('clap.hall', { ...KINDS.get('audio.reverb')!, id: 'clap.hall' });
        kinds.set('clap.organ', { ...KINDS.get('audio.sine')!, id: 'clap.organ' });
        const before = useGraphStore.getState().connections;
        useGraphStore.setState({ connections: new Map([['out.audio', { type: 'audio' }], ['synth.pitch', { type: 'control' }]]) as unknown as typeof before });
        const chosen = () => [...useGraphStore.getState().selectedConnectionIds];
        const drop = async (kind: string, wire: string) => {
            let shown: string[] = [];
            app(() => {
                shown = chosen();
                return { kinds: [kind], refused: [] };
            });
            await dropFiles([file('Some.clap')], AT, null, { wire });
            return shown;
        };
        expect(await drop('clap.hall', 'out.audio')).toEqual(['out.audio']);
        expect(insertKind).toHaveBeenCalledExactlyOnceWith('clap.hall', 'out.audio');
        expect([...useGraphStore.getState().selectedNodeIds]).toEqual(['hall']);
        expect([chosen(), edits]).toEqual([[], []]);

        await drop('clap.organ', 'out.audio');
        expect(await drop('clap.hall', 'synth.pitch')).toEqual([]);
        expect(insertKind).toHaveBeenCalledOnce();
        expect(edits).toHaveLength(2);
        useGraphStore.setState({ connections: before, selectedNodeIds: new Set(), selectedConnectionIds: new Set() });
    });

    it('needs the desktop app', async () => {
        const { asked } = engine();
        await dropFiles([file('Surge.clap')], AT, null);
        expect(asks()).toMatchObject([{ state: 'desktop' }]);
        expect(asked).toEqual([]);
    });

    it('that is a folder is one plugin, however deep it came in, and goes with every file in it', async () => {
        const clap = addon('clap', true, '.clap', 'plugin');
        const vst3 = addon('vst3', false, '.vst3', 'plugin');
        const { plugins, rest } = pluginsIn([at('0/new/Dexed.vst3/Contents/x86_64-linux/Dexed.so', 'code'), at('0/new/Dexed.vst3/moduleinfo.json', '{}'), at('0/new/read me.txt'), at('1/Dexed.vst3/a'), at('Kick.CLAP'), at('kick.wav'), at('2/hat.wav')], [clap, vst3]);
        expect(plugins.map(([plugin]) => [plugin.file.name, plugin.addon.id, plugin.parts.map(({ path }) => path)])).toEqual([
            ['Dexed.vst3', 'vst3', ['Dexed.vst3/Contents/x86_64-linux/Dexed.so', 'Dexed.vst3/moduleinfo.json']],
            ['Dexed.vst3', 'vst3', ['Dexed.vst3/a']],
            ['Kick.CLAP', 'clap', ['Kick.CLAP']],
        ]);
        // What lies beside a plugin is its own.
        expect(rest.map(({ path }) => path)).toEqual(['kick.wav', '2/hat.wav']);
        const sent = await packed(plugins.slice(0, 1));
        const length = new DataView(sent.buffer).getUint32(0, true);
        const text = new TextDecoder().decode(sent.subarray(4));
        expect(JSON.parse(text.slice(0, length))).toEqual([[[['Dexed.vst3/Contents/x86_64-linux/Dexed.so', 4], ['Dexed.vst3/moduleinfo.json', 2]]]]);
        expect(text.slice(length)).toBe('code{}');
    });

    it('that came in a zip goes to the app in every format and for every system it came in, the one to take first before the others', async () => {
        const { edits } = engine();
        const sent: string[] = [];
        app((bytes) => {
            sent.push(new TextDecoder().decode(bytes.subarray(4)));
            return { kinds: ['clap.org.surge'], refused: [] };
        });
        const zip = zipSync({ 'Surge/Manual.pdf': strToU8('pages'), 'Surge/shot.png': strToU8('picture'), 'Surge/Windows/Surge.clap': strToU8('exe'), 'Surge/Linux/Surge.clap': strToU8('elf'), '__MACOSX/Surge/._Surge.clap': strToU8('shadow') });
        await dropFiles([file('Surge-1.3.zip', zip.slice())], AT, null);
        expect(sent).toEqual(['[[[["Surge.clap",3]],[["Surge.clap",3]]]]exeelf']);
        expect(edits.map(({ lines }) => lines[0])).toEqual([expect.stringMatching(/ clap\.org\.surge$/)]);
        expect(asks()).toEqual([]);
    });

    it('dropped with others is one question; the person picks among them, and one that is refused says why', async () => {
        const { edits } = engine();
        const kinds = useCoreRuntime.getState().binding!.session.kinds as Map<string, Kind>;
        for (const [id, vendor] of [['clap.Hall', 'Willis'], ['clap.Room', 'Willis'], ['clap.Plate', 'Else']]) kinds.set(id!, { id, in: [], out: [], plugin: { format: 'clap', vendor, name: `Dragonfly ${id!.slice(5)}` } } as unknown as Kind);
        const words: unknown[] = [];
        const heard = (event: Event) => words.push((event as CustomEvent<{ words: string }>).detail.words);
        window.addEventListener('openjammer:ask', heard);
        const zip = () => file('Dragonfly.zip', zipSync({ 'D/Hall.clap': strToU8('a'), 'D/Room.clap': strToU8('b'), 'D/Win.clap': strToU8('c') }).slice());
        const invoke = app(() => ({ kinds: ['clap.Hall', 'clap.Room'], refused: [['Win.clap', 'it is made for Windows']] }));
        await dropFiles([zip()], AT, null);
        expect(invoke).toHaveBeenCalledOnce();
        expect(asks()).toMatchObject([{ state: 'failed', why: 'it is made for Windows', names: ['Win.clap'] }]);
        app(() => ({ kinds: ['clap.Hall', 'clap.Plate'], refused: [] }));
        await dropFiles([zip()], AT, null);
        window.removeEventListener('openjammer:ask', heard);
        expect(words).toEqual(['Willis', 'Dragonfly']);
        expect(edits).toEqual([]);
    });
});

describe('a zip', () => {
    it('is what it holds, and says nothing of what goes with it', async () => {
        const { edits } = engine();
        const kick = new Uint8Array(writeWav([new Float32Array([0, 0.5])], 48000));
        await dropFiles([file('Drums.zip', zipSync({ 'Drums/': new Uint8Array(), 'Drums/kick.wav': kick, 'Drums/hat.wav': kick, 'Drums/Licence.txt': strToU8('free') }).slice())], AT, null);
        expect(edits).toHaveLength(1);
        expect(edits[0]!.lines.filter((line) => line.startsWith('node ')).map((line) => line.match(/\w+\.wav/g))).toEqual([['kick.wav', 'hat.wav']]);
        expect(asks()).toEqual([]);
    });

    it('that cannot be read, or holds nothing to open, says so', async () => {
        const { edits } = engine();
        await dropFiles([file('torn.zip')], AT, null);
        await dropFiles([file('notes.zip', zipSync({ 'notes.txt': strToU8('words') }).slice())], AT, null);
        expect(asks()).toMatchObject([{ state: 'unknown', names: ['torn.zip'] }, { state: 'unknown', names: ['notes.txt'] }]);
        expect(edits).toEqual([]);
    });
});
