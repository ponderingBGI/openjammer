/**
 * Files dropped on the canvas (`dropFiles.ts`), on a fake engine: a file whose
 * add-on is on becomes its node at once; one whose add-on is not waits where it
 * was let go until the person says yes, or always; one nothing opens, one a
 * page cannot open and one refused say so on the spot and make nothing.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const web = vi.hoisted(() => ({ on: false }));
vi.mock('../coreSwitch', async (original) => ({ ...(await original<typeof import('../coreSwitch')>()), inWebCore: () => web.on }));

const toasts = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('sonner', () => ({ toast: toasts }));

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
        addon('comfyui', false, '.json', 'picture.comfyui.workflow', { desktop: true, opens: [{ ending: '.json', into: 'picture.comfyui.workflow', like: 'comfyui-workflow' }] }),
    ];
    let always = false;
    const doc = docFromLines([]);
    const edits: Array<{ lines: string[]; holder: unknown }> = [];
    const asked: string[] = [];
    const session = {
        kinds: KINDS,
        addons: async () => ({ addons, always }),
        keepBlob: async () => ok,
        request: async (line: string) => {
            asked.push(line);
            const said = answer(line);
            if (said.ok && line.startsWith('addon add ')) addons.find((a) => a.id === line.slice(10))!.on = true;
            if (line === 'addon always on') always = true;
            return line.startsWith('workflow add') && said === ok ? { ok: true, reasons: [], lines: [{ head: 'workflow', rest: 'flux-1' }] } : said;
        },
    };
    const model = (): CoreModel => ({ kinds: KINDS, patch: doc, layout: docFromLines([]) });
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
        expect(asks()).toMatchObject([{ state: 'asking', at: AT, opener: { addon: { id: 'soundfonts' } } }]);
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
        expect(edits[1]!.lines[0]).toBe('node comfyui picture.comfyui workflow="flux-1"');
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
