/**
 * Pictures on the core: reading `pixels`, knowing a generator by its ports,
 * the shapes, the failures in a few words, and the feed that keeps a picture
 * fresh without a blind timer.
 */

import { describe, expect, it, vi } from 'vitest';
import {
    familyOf,
    formatSeconds,
    failureKind,
    failureOf,
    failureReason,
    generatorKinds,
    generatorOf,
    generatorShowsInput,
    grantCommand,
    insideReaches,
    moreInputs,
    nodeOfOp,
    opReaches,
    outsideOf,
    parsePixels,
    serviceName,
    shapeOfSize,
    shapeOfText,
    shapeSize,
    pictureLevels,
    upstreamOf,
} from '../corePictures';
import { KEPT_PICTURES, PictureFeed, PROBE_SIDE, SETTLE_AGAIN_MS } from '../corePictureFeed';
import { CoreJobs, jobsOf, parseJobNews, type JobNews, type JobsSession } from '../coreJobs';
import { categoryOf, genericDefinition, kindTitle } from '../projection';
import { CATEGORY_CHIP } from '../../engine/nodeStandards';
import { hiddenInputCount, inputShown } from '../shownInputs';
import { docFromLines, type Kind } from '../protocol';
import type { CoreAnswer } from '../CoreSession';
import { PICTURE_INPUT_HINTS } from '../../hints';
import shipped from './fixtures/kinds.json';
import older from './fixtures/olderGenerators.json';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
/** Generators of the shape `picture.openai` and `picture.comfyui` had before the contract: width and height, one picture, a seed, no `sends`. */
const OLDER = new Map((older as Kind[]).map((kind) => [kind.id, kind]));

/** The kind on the generator contract (plan section 1), as the engine says it (`picture.codex`, from its own branch). */
const CODEX: Kind = KINDS.get('picture.codex')!;

/** The Gemini generator on the same contract, as the engine says it. */
const BANANA: Kind = KINDS.get('picture.banana')!;

const pixelsOf = (width: number, height: number, fill: number) => Buffer.from(new Uint8Array(width * height * 4).fill(fill)).toString('base64');

describe('reading pixels', () => {
    it('reads a picture, an empty one, and refuses one that does not add up', () => {
        const read = parsePixels(`gen.picture 2x1 ${pixelsOf(2, 1, 7)}`);
        expect(read).toMatchObject({ width: 2, height: 1 });
        expect(read !== 'empty' && read !== null && Array.from(read.rgba)).toEqual([7, 7, 7, 7, 7, 7, 7, 7]);
        expect(parsePixels('gen.picture 0x0')).toBe('empty');
        expect(parsePixels(`gen.picture 3x1 ${pixelsOf(2, 1, 7)}`)).toBeNull();
        expect(parsePixels('gen.picture big')).toBeNull();
    });

    it('marks two pictures apart, and the same one alike', () => {
        const a = parsePixels(`g.picture 2x2 ${pixelsOf(2, 2, 1)}`);
        const b = parsePixels(`g.picture 2x2 ${pixelsOf(2, 2, 2)}`);
        const again = parsePixels(`g.picture 2x2 ${pixelsOf(2, 2, 1)}`);
        if (!a || a === 'empty' || !b || b === 'empty' || !again || again === 'empty') throw new Error('not read');
        expect(a.mark).not.toBe(b.mark);
        expect(a.mark).toBe(again.mark);
    });
});

describe('generators, by their ports', () => {
    it('knows the shipped ones and the contract, and nothing else', () => {
        expect(generatorOf(OLDER.get('my.sized'))).toMatchObject({ job: true, take: { name: 'take' }, width: { name: 'width' } });
        expect(generatorOf(OLDER.get('my.paint'))).toMatchObject({ again: { name: 'seed' }, images: [{ name: 'image' }] });
        // ComfyUI and the images API are on the contract: shape and take, four pictures, said,
        // and width and height as an exact size beside the shape, not drawn by the card.
        for (const id of ['picture.comfyui', 'picture.openai']) {
            const generator = generatorOf(KINDS.get(id))!;
            expect(generator).toMatchObject({ job: true, shape: { name: 'shape' }, take: { name: 'take' }, again: { name: 'take' }, said: { name: 'said' }, exact: { width: { name: 'width' }, height: { name: 'height' } } });
            expect(generator.width).toBeUndefined();
            expect(generator.images.map((port) => port.name)).toEqual(['image', 'image2', 'image3', 'image4']);
            expect([...generator.drawn].sort()).toEqual(['prompt', 'shape', 'take']);
        }
        const codex = generatorOf(CODEX)!;
        expect(codex.shape?.name).toBe('shape');
        expect(codex.width).toBeUndefined();
        expect(codex.said?.name).toBe('said');
        expect(codex.images.map((port) => port.name)).toEqual(['image', 'image2', 'image3', 'image4']);
        expect([...codex.drawn].sort()).toEqual(['prompt', 'shape', 'take']);
        for (const id of ['picture.plasma', 'picture.fill', 'picture.out', 'text.join', 'audio.sine']) expect(generatorOf(KINDS.get(id))).toBeNull();
    });

    it('keeps under More what the card does not draw', () => {
        const sized = OLDER.get('my.sized')!;
        expect(moreInputs(sized, generatorOf(sized)!).map((port) => port.name)).toEqual(['model', 'url', 'wait']);
        const openai = KINDS.get('picture.openai')!;
        expect(moreInputs(openai, generatorOf(openai)!).map((port) => port.name)).toEqual(['model', 'url', 'wait', 'width', 'height']);
        const comfy = KINDS.get('picture.comfyui')!;
        expect(moreInputs(comfy, generatorOf(comfy)!).map((port) => port.name)).toEqual(['negative', 'checkpoint', 'steps', 'cfg', 'strength', 'workflow', 'server', 'wait', 'size', 'width', 'height', 'seed']);
        // Every one of them has a few words on hover.
        for (const port of [...moreInputs(openai, generatorOf(openai)!), ...moreInputs(comfy, generatorOf(comfy)!)]) expect(PICTURE_INPUT_HINTS[port.name]?.hint, port.name).toBeTruthy();
        expect(moreInputs(CODEX, generatorOf(CODEX)!).map((port) => port.name)).toEqual(['model', 'wait']);
    });

    it('keeps an input that is there for older patches out of More until a patch sets it', () => {
        const comfy = KINDS.get('picture.comfyui')!;
        const names = (values: Record<string, unknown>) => moreInputs(comfy, generatorOf(comfy)!, values).map((port) => port.name);
        expect(names({})).toEqual(['negative', 'checkpoint', 'steps', 'cfg', 'strength', 'workflow', 'server', 'wait', 'size']);
        expect(names({ seed: 1, width: 0, height: '0' })).toEqual(['negative', 'checkpoint', 'steps', 'cfg', 'strength', 'workflow', 'server', 'wait', 'size']);
        expect(names({ seed: 7, width: 768 })).toEqual(['negative', 'checkpoint', 'steps', 'cfg', 'strength', 'workflow', 'server', 'wait', 'size', 'width', 'seed']);
        const openai = KINDS.get('picture.openai')!;
        expect(moreInputs(openai, generatorOf(openai)!, {}).map((port) => port.name)).toEqual(['model', 'url', 'wait']);
        expect(moreInputs(openai, generatorOf(openai)!, { height: 1536 }).map((port) => port.name)).toEqual(['model', 'url', 'wait', 'height']);
        // Inputs of other kinds with the same names are not older-patch inputs.
        const sized = OLDER.get('my.sized')!;
        expect(moreInputs(sized, generatorOf(sized)!, {}).map((port) => port.name)).toEqual(['model', 'url', 'wait']);
    });

    it('shows only the reference pictures as sockets until one is wired', () => {
        const comfy = KINDS.get('picture.comfyui')!;
        const read = () => undefined;
        expect(generatorShowsInput(generatorOf(comfy)!, 'image')).toBe(true);
        expect(inputShown(comfy.id, 'gen', 'image', read, comfy)).toBe(true);
        expect(inputShown(comfy.id, 'gen', 'prompt', read, comfy)).toBe(false);
        expect(inputShown(comfy.id, 'gen', 'steps', read, comfy)).toBe(false);
        expect(inputShown(comfy.id, 'gen', 'image4', read, comfy)).toBe(true);
        expect(hiddenInputCount(comfy.id, [], comfy)).toBe(comfy.in.length - 4);
        expect(hiddenInputCount(comfy.id, ['prompt'], comfy)).toBe(comfy.in.length - 5);
        // A kind that is not a generator keeps showing every input.
        expect(inputShown('picture.plasma', 'p', 'seed', read, KINDS.get('picture.plasma'))).toBe(true);
    });

    it('lists the generators by family, and names each as a person knows it', () => {
        expect(generatorKinds(KINDS.values()).map((kind) => kind.id)).toEqual(['picture.codex', 'picture.comfyui', 'picture.banana', 'picture.openai']);
        expect(familyOf('picture.codex').name).toBe('ChatGPT');
        expect(familyOf('picture.banana').name).toBe('Gemini');
        expect(familyOf('picture.comfyui').name).toBe('ComfyUI');
        expect(familyOf('picture.openai').name).toBe('Images API');
        expect(familyOf('my.painter')).toEqual({ name: 'Painter', glyph: 'frame' });
        // In menus a generator is a Picture, by its family; on the canvas, "Picture" alone.
        expect(kindTitle(CODEX)).toBe('Picture · ChatGPT');
        expect(kindTitle(BANANA)).toBe('Picture · Gemini');
        expect(familyOf(BANANA.id)).toEqual({ name: 'Gemini', glyph: 'spark' });
        expect(genericDefinition(BANANA).name).toBe('Picture');
        expect(genericDefinition(CODEX).name).toBe('Picture');
    });

    it('puts a generator in the picture category, which shows no chip; other picture kinds keep theirs', () => {
        expect(categoryOf(CODEX)).toBe('picture');
        expect(categoryOf(KINDS.get('picture.openai'))).toBe('picture');
        expect(CATEGORY_CHIP.picture).toBe(false);
        for (const id of ['picture.out', 'picture.plasma', 'picture.fill']) {
            const category = categoryOf(KINDS.get(id));
            expect(category).toBe('utility');
            expect(CATEGORY_CHIP[category]).toBe(true);
        }
    });

    it('reads the contract kind as the engine gives it: shape as text, take, four pictures, said', () => {
        const codex = generatorOf(CODEX)!;
        expect(codex).toMatchObject({ job: true, shape: { name: 'shape', type: 'text', default: 'square' }, take: { name: 'take' }, again: { name: 'take' }, said: { name: 'said' } });
        expect(shapeOfText(String(codex.shape!.default))).toBe('square');
        expect(['square', 'wide', 'tall'].map(shapeOfText)).toEqual(['square', 'wide', 'tall']);
        // Only the four pictures show as sockets; the rest is on the card or under More.
        expect(CODEX.in.filter((port) => inputShown(CODEX.id, 'gen', port.name, () => undefined, CODEX)).map((port) => port.name)).toEqual(['image', 'image2', 'image3', 'image4']);
    });
    it('reads picture.banana as the engine gives it: the same contract as picture.codex', () => {
        const banana = generatorOf(BANANA)!;
        expect(banana).toMatchObject({ job: true, shape: { name: 'shape', type: 'text', default: 'square' }, take: { name: 'take' }, again: { name: 'take' }, said: { name: 'said' } });
        expect(banana.width).toBeUndefined();
        expect([...banana.drawn].sort()).toEqual(['prompt', 'shape', 'take']);
        expect(banana.images.map((port) => port.name)).toEqual(['image', 'image2', 'image3', 'image4']);
        expect(moreInputs(BANANA, banana).map((port) => port.name)).toEqual(['model', 'wait']);
        expect(categoryOf(BANANA)).toBe('picture');
        expect(shapeSize(banana, 'tall')).toBeNull();
        expect(BANANA.in.filter((port) => inputShown(BANANA.id, 'gen', port.name, () => undefined, BANANA)).map((port) => port.name)).toEqual(['image', 'image2', 'image3', 'image4']);
        expect(hiddenInputCount(BANANA.id, [], BANANA)).toBe(BANANA.in.length - 4);
    });
});

describe('shape', () => {
    it('gives a width-and-height kind its sizes from its default', () => {
        const sized = generatorOf(OLDER.get('my.sized'))!;
        expect(shapeSize(sized, 'square')).toEqual({ width: 1024, height: 1024 });
        expect(shapeSize(sized, 'wide')).toEqual({ width: 1536, height: 1024 });
        expect(shapeSize(sized, 'tall')).toEqual({ width: 1024, height: 1536 });
        const paint = generatorOf(OLDER.get('my.paint'))!;
        expect(shapeSize(paint, 'wide')).toEqual({ width: 768, height: 512 });
        // A kind with a shape makes its own size from it.
        expect(shapeSize(generatorOf(KINDS.get('picture.comfyui'))!, 'wide')).toBeNull();
        expect(shapeSize(generatorOf(CODEX)!, 'wide')).toBeNull();
    });

    it('reads a shape back from a size or a text', () => {
        expect(shapeOfSize(1536, 1024)).toBe('wide');
        expect(shapeOfSize(1024, 1536)).toBe('tall');
        expect(shapeOfSize(1024, 1080)).toBe('square');
        expect(shapeOfText('wide')).toBe('wide');
        expect(shapeOfText('9:16')).toBe('tall');
        expect(shapeOfText('nonsense')).toBeNull();
    });
});

describe('failures in a few words', () => {
    it('reads the engine\'s reasons loosely', () => {
        expect(failureKind("kind 'picture.comfyui' is run by a program on this computer ('python3 worker.py') and needs: net. If you trust this version of it, allow it with: oj grant picture.comfyui")).toBe('grant');
        expect(failureKind('the service says to slow down or that the account has no credit (HTTP 429): You exceeded your current quota.')).toBe('limit');
        expect(failureKind("You've hit your usage limit. Try again at 4:12 PM.")).toBe('limit');
        expect(failureKind('the service refused the key in OPENAI_API_KEY (HTTP 401): Incorrect API key provided.')).toBe('signin');
        expect(failureKind('set OPENAI_API_KEY to your key for the service before running oj')).toBe('signin');
        expect(failureKind('Not logged in. Run codex login.')).toBe('signin');
        expect(failureKind('cannot reach the images service at http://127.0.0.1:9')).toBe('failed');
    });

    it('says the reason without what the card already says', () => {
        const line = "node 'gen' failed a job: the worker failed: the service refused the request (HTTP 400): bad";
        expect(failureOf(line, 'gen')).toBe(true);
        expect(failureOf(line, 'ge')).toBe(false);
        expect(failureReason(line)).toBe('the service refused the request (HTTP 400): bad');
    });

    it('gives the grant command, with the patch when it is known', () => {
        const why = 'If you trust this version of it, allow it with: oj grant picture.comfyui';
        expect(grantCommand(why)).toBe('oj grant picture.comfyui');
        expect(grantCommand(why, undefined, '/home/me/My Songs/a.oj')).toBe('oj grant picture.comfyui "/home/me/My Songs/a.oj"');
        expect(grantCommand('refused', 'picture.codex', '/p/a.oj')).toBe('oj grant picture.codex /p/a.oj');
        expect(grantCommand('refused')).toBeNull();
    });
});

describe('where a picture comes from', () => {
    it('follows wires upstream and names the node of an op', () => {
        const patch = docFromLines(['node a text.join', 'node b picture.openai', 'node c picture.out', 'node d audio.sine', 'wire a.text -> b.prompt', 'wire b.picture -> c.picture']);
        expect([...upstreamOf(patch, 'c').keys()].sort()).toEqual(['a', 'b', 'c']);
        expect(upstreamOf(patch, 'd')).toEqual(new Map([['d', null]]));
        // From some inputs of a node only: what feeds the others does not count.
        expect([...upstreamOf(patch, new Map([['b', new Set(['url'])]])).keys()]).toEqual(['b']);
        expect(nodeOfOp({ op: 'set', ref: 'b.prompt' })).toBe('b');
        expect(nodeOfOp({ op: 'kind', id: 'b' })).toBe('b');
        expect(nodeOfOp({ op: 'wire', to: 'c.picture' })).toBe('c');
    });
});

describe('where a picture inside a group comes from', () => {
    // `box` is a group with `gen` inside; its input `words` leads to gen's prompt, `other` to a node beside it.
    const BOX: Kind = {
        id: 'group.box', dir: '/song/kinds/group.box', patch: true, out: [],
        in: [
            { name: 'words', flow: 'value', type: 'text', inside: ['up.a'] },
            { name: 'other', flow: 'value', type: 'text', inside: ['aside.a'] },
        ],
    } as unknown as Kind;
    const kinds = new Map([...KINDS, [BOX.id, BOX]]);
    const inside = docFromLines(['node gen picture.openai', 'node up text.join', 'node aside text.join', 'wire up.text -> gen.prompt']);
    const insides = new Map([['group.box', { patch: inside }]]);
    const patch = docFromLines(['node box group.box', 'node w text.join', 'node z text.join', 'node far text.join', 'wire far.text -> w.a', 'wire w.text -> box.words', 'wire z.text -> box.other']);
    const levels = pictureLevels(patch, kinds, insides, 'box/gen');

    it('finds what feeds it inside, and the inputs of the group that lead to it with what feeds them', () => {
        expect(levels).toEqual([
            { kind: 'group.box', feeders: new Map([['gen', null], ['up', null]]) },
            { kind: null, feeders: new Map([['box', new Set(['words'])], ['w', null], ['far', null]]) },
        ]);
        // A node of the patch itself: the patch alone.
        expect(pictureLevels(patch, kinds, insides, 'w')).toEqual([{ kind: null, feeders: new Map([['w', null], ['far', null]]) }]);
        // An inside not read yet: nothing is known.
        expect(pictureLevels(patch, kinds, new Map(), 'box/gen')).toEqual([]);
    });

    it('says which edits reach it: inside, and of the inputs that lead to it', () => {
        const inBox = (line: string) => insideReaches(levels, kinds, 'group.box', line);
        expect(inBox('set gen.prompt "a fox"')).toBe(true);
        expect(inBox('set gen.take 2')).toBe(true);
        expect(inBox('set up.a "x"')).toBe(true);
        expect(inBox('del up')).toBe(true);
        expect(inBox('wire aside.text -> gen.url')).toBe(true);
        expect(inBox('set aside.a "x"')).toBe(false);
        expect(inBox('layout node gen place x=1 y=2')).toBe(false);
        expect(inBox('out picture picture value picture <- gen.picture')).toBe(false);
        // An input of the group put in place or taken away, when it leads to what feeds it.
        expect(inBox('in words value text default="" -> up.a')).toBe(true);
        expect(inBox('in other value text default="" -> aside.a')).toBe(false);
        expect(inBox('remove in words')).toBe(true);
        expect(inBox('remove in other')).toBe(false);
        // Another kind's inside, the same names.
        expect(insideReaches(levels, kinds, 'group.else', 'set gen.prompt "x"')).toBe(false);
        // The patch around it: the group's input that leads to it, and what feeds that, not its other input.
        expect(opReaches(levels, null, { op: 'set', ref: 'box.words' })).toBe(true);
        expect(opReaches(levels, null, { op: 'wire', to: 'box.words' })).toBe(true);
        expect(opReaches(levels, null, { op: 'set', ref: 'far.b' })).toBe(true);
        expect(opReaches(levels, null, { op: 'kind', id: 'box' })).toBe(true);
        expect(opReaches(levels, null, { op: 'set', ref: 'box.other' })).toBe(false);
        expect(opReaches(levels, null, { op: 'set', ref: 'z.a' })).toBe(false);
        // A node inside does not answer to its name in the patch around it.
        expect(opReaches(levels, null, { op: 'set', ref: 'gen.prompt' })).toBe(false);
    });
});

describe('the picture feed', () => {
    /** A session whose `pixels` answers come from a list, each when the test lets it. */
    function fakeSession(answers: string[]) {
        const asked: string[] = [];
        const request = vi.fn(async (line: string): Promise<CoreAnswer> => {
            asked.push(line);
            const next = answers.shift() ?? answers[answers.length - 1] ?? 'gen.picture 0x0';
            return { ok: true, lines: [{ head: 'pixels', rest: next }], reasons: [] };
        });
        return { request, asked };
    }

    it('asks for the side it was given, and keeps the last picture through an empty answer', async () => {
        const session = fakeSession([`gen.picture 1x1 ${pixelsOf(1, 1, 9)}`, 'gen.picture 0x0']);
        const feed = new PictureFeed(session, 'gen.picture', 640);
        expect(await feed.refresh()).toBe('changed');
        expect(session.asked).toEqual(['pixels gen.picture 640']);
        expect(feed.get()).toMatchObject({ holds: 'picture', version: 1, waitingSince: null });
        expect(await feed.refresh()).toBe('empty');
        expect(feed.get().picture?.width).toBe(1);
        expect(feed.get().holds).toBe('empty');
    });

    it('settles after an edit: once more when the first answer is the old picture', async () => {
        vi.useFakeTimers();
        try {
            const old = `gen.picture 1x1 ${pixelsOf(1, 1, 1)}`;
            const session = fakeSession([old, old, `gen.picture 1x1 ${pixelsOf(1, 1, 2)}`]);
            const feed = new PictureFeed(session, 'gen.picture', 640);
            await feed.refresh();
            const settled = feed.settle();
            await vi.advanceTimersByTimeAsync(SETTLE_AGAIN_MS + 1);
            expect(await settled).toBe('changed');
            expect(session.request).toHaveBeenCalledTimes(3);
        } finally {
            vi.useRealTimers();
        }
    });

    it('asks once for refreshes that come while one waits, and says since when it waits', async () => {
        let release: () => void = () => {};
        const request = vi.fn((): Promise<CoreAnswer> => new Promise((resolve) => {
            release = () => resolve({ ok: true, lines: [{ head: 'pixels', rest: 'gen.picture 0x0' }], reasons: [] });
        }));
        const feed = new PictureFeed({ request }, 'gen.picture', 256);
        const first = feed.refresh({ watch: true });
        await Promise.resolve();
        expect(feed.get().waitingSince).not.toBeNull();
        const second = feed.refresh();
        const third = feed.refresh();
        expect(second).toBe(third);
        release();
        await first;
        await Promise.resolve();
        release();
        await second;
        expect(request).toHaveBeenCalledTimes(2);
        expect(feed.get().waitingSince).toBeNull();
    });

    it('never takes a slow answer it was not watching for as a job: only one asked after a change says it waits', async () => {
        let release: () => void = () => {};
        const request = vi.fn((): Promise<CoreAnswer> => new Promise((resolve) => {
            release = () => resolve({ ok: true, lines: [{ head: 'pixels', rest: `gen.picture 1x1 ${pixelsOf(1, 1, 3)}` }], reasons: [] });
        }));
        const feed = new PictureFeed({ request }, 'gen.picture', 640);
        const poll = feed.refresh();
        await Promise.resolve();
        expect(feed.get().waitingSince).toBeNull();
        release();
        await poll;
        const settled = feed.settle();
        await Promise.resolve();
        await Promise.resolve();
        expect(feed.get().waitingSince).not.toBeNull();
        // The echo of the card's own op settles too: it shares the settle on its way.
        expect(feed.settle()).toBe(settled);
        release();
        // The old picture again: asked once more, a moment later, still watched.
        await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3));
        expect(feed.get().waitingSince).not.toBeNull();
        release();
        expect(await settled).toBe('same');
        expect(feed.get().waitingSince).toBeNull();
    });

    it('polls with a tiny picture first, and fetches the full one only when it changed', async () => {
        let colour = 1;
        const asked: string[] = [];
        const request = vi.fn(async (line: string): Promise<CoreAnswer> => {
            asked.push(line);
            const side = Number(line.split(' ')[2]);
            return { ok: true, lines: [{ head: 'pixels', rest: `gen.picture ${side}x1 ${pixelsOf(side, 1, colour)}` }], reasons: [] };
        });
        const feed = new PictureFeed({ request }, 'gen.picture', 640);
        // Nothing shown yet: the full picture at once.
        expect(await feed.refresh({ probe: true })).toBe('changed');
        expect(asked).toEqual(['pixels gen.picture 640']);
        // The first probe has nothing to compare with: probe and full.
        expect(await feed.refresh({ probe: true })).toBe('same');
        expect(asked.slice(1)).toEqual([`pixels gen.picture ${PROBE_SIDE}`, 'pixels gen.picture 640']);
        // The same probe again: no full picture.
        expect(await feed.refresh({ probe: true })).toBe('same');
        expect(asked.slice(3)).toEqual([`pixels gen.picture ${PROBE_SIDE}`]);
        colour = 2;
        expect(await feed.refresh({ probe: true })).toBe('changed');
        expect(asked.slice(4)).toEqual([`pixels gen.picture ${PROBE_SIDE}`, 'pixels gen.picture 640']);
    });

    it('after a reconnect or a reload, an empty answer empties the frame', async () => {
        const session = fakeSession([`gen.picture 1x1 ${pixelsOf(1, 1, 4)}`, 'gen.picture 0x0', 'gen.picture 0x0']);
        const feed = new PictureFeed(session, 'gen.picture', 640);
        await feed.refresh();
        expect(await feed.refresh()).toBe('empty');
        expect(feed.get().picture).not.toBeNull();
        expect(await feed.refresh({ fresh: true })).toBe('empty');
        expect(feed.get()).toMatchObject({ picture: null, holds: 'empty' });
        expect(new PictureFeed(session, 'gen.picture', 640).get().picture).toBeNull();
    });

    it('keeps at most a few pictures for a session, by output and side, the least recently used forgotten first', async () => {
        const session = fakeSession([]);
        session.request.mockImplementation(async (line: string) => ({ ok: true, lines: [{ head: 'pixels', rest: `${line.split(' ')[1]} 1x1 ${pixelsOf(1, 1, 8)}` }], reasons: [] }));
        for (let at = 0; at <= KEPT_PICTURES; at++) await new PictureFeed(session, `n${at}.picture`, 640).refresh();
        expect(new PictureFeed(session, 'n0.picture', 640).get().picture).toBeNull();
        expect(new PictureFeed(session, `n${KEPT_PICTURES}.picture`, 640).get().picture).not.toBeNull();
        // A thumbnail of the same output is another picture.
        expect(new PictureFeed(session, `n${KEPT_PICTURES}.picture`, 256).get().picture).toBeNull();
    });

    it('says the seconds, then minutes and seconds from a minute on', () => {
        expect([0, 9, 59, 60, 65, 600, 3725].map(formatSeconds)).toEqual(['0 s', '9 s', '59 s', '1:00', '1:05', '10:00', '1:02:05']);
    });

    it('shows a picture a face had before at once, from what the session kept', async () => {
        const session = fakeSession([`gen.picture 1x1 ${pixelsOf(1, 1, 5)}`]);
        await new PictureFeed(session, 'gen.picture', 640).refresh();
        expect(new PictureFeed(session, 'gen.picture', 640).get().picture?.width).toBe(1);
        expect(new PictureFeed(fakeSession([]), 'gen.picture', 640).get().picture).toBeNull();
    });
});

describe('the jobs an engine says', () => {
    it('reads every line of job news, and nothing else', () => {
        expect(parseJobNews('gen waiting')).toEqual({ node: 'gen', news: { what: 'waiting', waits: 'worker' } });
        expect(parseJobNews('gen started')).toEqual({ node: 'gen', news: { what: 'started' } });
        expect(parseJobNews('gen progress 0.500 making')).toEqual({ node: 'gen', news: { what: 'progress', amount: 0.5, word: 'making' } });
        expect(parseJobNews('gen progress 0.250')).toEqual({ node: 'gen', news: { what: 'progress', amount: 0.25, word: null } });
        expect(parseJobNews('gen done kept 0.000')).toEqual({ node: 'gen', news: { what: 'done', kept: true, seconds: 0 } });
        expect(parseJobNews('gen done ran 12.500')).toEqual({ node: 'gen', news: { what: 'done', kept: false, seconds: 12.5 } });
        expect(parseJobNews('gen failed "no key, set it"')).toEqual({ node: 'gen', news: { what: 'failed', reason: 'no key, set it' } });
        expect(parseJobNews('gen stopped')).toEqual({ node: 'gen', news: { what: 'stopped' } });
        // A job that waits for the bytes of a photo that are not here yet says why in one more word.
        expect(parseJobNews('gen waiting missing')).toEqual({ node: 'gen', news: { what: 'waiting', waits: 'missing' } });
        expect(parseJobNews('gen waiting press')).toEqual({ node: 'gen', news: { what: 'waiting', waits: 'press' } });
        for (const bad of ['', 'gen', 'gen progress x', 'gen sings']) expect(parseJobNews(bad), bad).toBeNull();
    });

    /** A session whose `jobs` answer is given, and which says news when told. */
    function fakeSession(jobs: CoreAnswer) {
        const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
        const said: string[] = [];
        const session = {
            request: vi.fn(async (line: string): Promise<CoreAnswer> => {
                said.push(line);
                return line === 'jobs' ? jobs : { ok: true, lines: [], reasons: [] };
            }),
            on: (event: string, listener: (...args: unknown[]) => void) => {
                if (!listeners.has(event)) listeners.set(event, new Set());
                listeners.get(event)!.add(listener);
                return () => listeners.get(event)?.delete(listener);
            },
        };
        const emit = (event: string, ...args: unknown[]) => listeners.get(event)?.forEach((listener) => listener(...args));
        const news = (line: string) => {
            const read = parseJobNews(line)!;
            emit('job', read.node, read.news as JobNews);
        };
        return { session: session as unknown as JobsSession, said, emit, news };
    }
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    it('knows an older engine by its refusal of jobs: it is not live, and nothing runs', async () => {
        const { session } = fakeSession({ ok: false, lines: [], reasons: ["unknown request 'jobs'"] });
        const board = new CoreJobs(session);
        expect(board.live).toBeNull();
        await flush();
        expect(board.live).toBe(false);
        expect(board.get('gen')).toBeNull();
    });

    it('reads what runs and what waits when it comes in, then follows the news', async () => {
        const { session, news } = fakeSession({ ok: true, lines: [{ head: 'running', rest: 'one 0.300 making' }, { head: 'waiting', rest: 'two' }], reasons: [] });
        const board = new CoreJobs(session);
        await flush();
        expect(board.live).toBe(true);
        expect(board.get('one')).toMatchObject({ phase: 'running', amount: 0.3, word: 'making' });
        expect(board.get('two')).toMatchObject({ phase: 'waiting', word: null });
        const ended: string[] = [];
        board.onEnd((node, end) => ended.push(`${node} ${end}`));
        const before = board.version;
        news('one done ran 4.000');
        news('two started');
        news('two progress 0.100 asking');
        expect(board.version).toBeGreaterThan(before);
        expect(board.get('one')).toBeNull();
        expect(board.get('two')).toMatchObject({ phase: 'running', amount: 0.1, word: 'asking' });
        news('two failed "HTTP 429"');
        expect(board.get('two')).toBeNull();
        expect(ended).toEqual(['one done', 'two failed']);
    });

    it('tells when a job begins: started, or waiting its turn; waiting for a press is no job', async () => {
        const { session, news } = fakeSession({ ok: true, lines: [], reasons: [] });
        const board = new CoreJobs(session);
        await flush();
        const begun: string[] = [];
        const off = board.onBegin((node) => begun.push(node));
        news('one waiting press');
        news('one waiting');
        news('two waiting missing');
        news('one started');
        news('one progress 0.500 making');
        news('one stopped');
        expect(begun).toEqual(['one', 'two', 'one']);
        off();
        news('two started');
        expect(begun).toEqual(['one', 'two', 'one']);
    });

    it('reads a job that waits for missing bytes as one that waits', async () => {
        const { session, news } = fakeSession({ ok: true, lines: [{ head: 'waiting', rest: 'gen missing' }], reasons: [] });
        const board = new CoreJobs(session);
        await flush();
        expect(board.get('gen')).toMatchObject({ phase: 'waiting', word: null });
        expect(board.get('gen missing')).toBeNull();
        news('gen started');
        expect(board.get('gen')).toMatchObject({ phase: 'running' });
    });

    it('asks again after a reconnect or a reload, and forgets what ran before', async () => {
        const { session, emit, news, said } = fakeSession({ ok: true, lines: [], reasons: [] });
        const board = new CoreJobs(session);
        await flush();
        news('gen started');
        expect(board.get('gen')).not.toBeNull();
        emit('loaded', {});
        await flush();
        expect(said.filter((line) => line === 'jobs')).toHaveLength(2);
        expect(board.get('gen')).toBeNull();
    });

    it('stops a job with cancel and its node, never with stop', async () => {
        const { session, said } = fakeSession({ ok: true, lines: [], reasons: [] });
        await jobsOf(session).cancel('gen');
        expect(said).toContain('cancel gen');
        expect(said.some((line) => line.startsWith('stop'))).toBe(false);
        // One board a session.
        expect(jobsOf(session)).toBe(jobsOf(session));
    });
});

describe('where a generator sends the words', () => {
    it('says the service and the plan, from the kind\'s sends and costs', () => {
        const codex = (shipped as Kind[]).find((kind) => kind.id === 'picture.codex')!;
        expect(outsideOf(codex)).toBe('Sends to OpenAI. Uses your plan.');
        const banana = (shipped as Kind[]).find((kind) => kind.id === 'picture.banana')!;
        expect(outsideOf(banana)).toBe('Sends to Google. Uses your plan.');
        expect(serviceName('google')).toBe('Google');
        expect(outsideOf({ sends: ['openai'] })).toBe('Sends to OpenAI.');
        expect(outsideOf({ costs: 'attempt' })).toBe('Uses your plan.');
        expect(outsideOf({ sends: ['openai', 'example.net'] })).toBe('Sends to OpenAI and example.net.');
        expect(outsideOf({})).toBeNull();
        expect(outsideOf(OLDER.get('my.paint')!)).toBeNull();
        // ComfyUI sends to a server the person names; the images API costs money a picture.
        expect(outsideOf(KINDS.get('picture.comfyui')!)).toBe('Sends to a ComfyUI server. Each picture counts as a run.');
        expect(outsideOf(KINDS.get('picture.openai')!)).toBe('Sends to OpenAI. Each picture is paid.');
        expect(serviceName('mystery')).toBe('mystery');
    });
});

describe('a Photo (picture.file)', () => {
    it('is called Photo, shows no category chip, and hides its file socket until it is wired', () => {
        const kind = KINDS.get('picture.file')!;
        expect(kindTitle(kind)).toBe('Photo');
        expect(categoryOf(kind)).toBe('picture');
        expect(CATEGORY_CHIP[categoryOf(kind)]).toBe(false);
        expect(hiddenInputCount('picture.file', [], kind)).toBe(1);
        expect(hiddenInputCount('picture.file', ['file'], kind)).toBe(0);
        expect(generatorOf(kind)).toBeNull();
    });
});
