/**
 * Reference slots and takes as patch lines (`pictureRefs.ts`): which slots a
 * generator shows, where a photo the card makes goes, what taking a slot
 * away deletes, how a `result` line reads, which take is shown, which is
 * dimmed, and the lines that go back to one (the `via` check included).
 */

import { describe, expect, it } from 'vitest';
import {
    fixedInputs,
    freeImageInput,
    goBackLines,
    judgeTake,
    localTake,
    isPhotoFile,
    madeByCard,
    parseTake,
    photoFiles,
    photoName,
    photoNodeLines,
    referencePlace,
    referenceSlots,
    removeReferenceLines,
    takeGone,
    takeIsCurrent,
    takesOf,
    takeWords,
} from '../pictureRefs';
import { generatorOf } from '../corePictures';
import { nodeSize, PHOTO_CARD, PICTURE_SLOT_ROW, PICTURE_TAKES_ROW, type CoreModel } from '../projection';
import { docFromLines, type Kind } from '../protocol';
import shipped from './fixtures/kinds.json';
import older from './fixtures/olderGenerators.json';

/** The shipped kinds, and generators of the older shape: `my.paint` takes one picture, `my.sized` none. */
const KINDS = new Map([...(shipped as Kind[]), ...(older as Kind[])].map((kind) => [kind.id, kind]));
const model = (patch: string[], layout: string[] = []): CoreModel => ({ kinds: KINDS, patch: docFromLines(patch), layout: docFromLines(layout) });
const H1 = 'a'.repeat(64);
const H2 = 'b'.repeat(64);
const PIC = 'c'.repeat(64);
const codex = generatorOf(KINDS.get('picture.codex'))!;
const paint = generatorOf(KINDS.get('my.paint'))!;
const sized = generatorOf(KINDS.get('my.sized'))!;

describe('reference slots', () => {
    it('shows the wired inputs in port order, then one free slot, until all four are used', () => {
        expect(referenceSlots(codex, {})).toEqual({ filled: [], free: 'image' });
        expect(referenceSlots(codex, { image3: 'p.picture', image: 'q.picture' })).toEqual({
            filled: [{ port: 'image', from: 'q.picture' }, { port: 'image3', from: 'p.picture' }],
            free: 'image2',
        });
        const all = { image: 'a.picture', image2: 'b.picture', image3: 'c.picture', image4: 'd.picture' };
        expect(referenceSlots(codex, all).free).toBeNull();
        expect(referenceSlots(codex, all).filled).toHaveLength(4);
    });

    it('gives a kind with one picture input one slot, and a kind with none no slot', () => {
        expect(referenceSlots(paint, {})).toEqual({ filled: [], free: 'image' });
        expect(referenceSlots(paint, { image: 'p.picture' })).toEqual({ filled: [{ port: 'image', from: 'p.picture' }], free: null });
        expect(sized.images).toEqual([]);
        expect(referenceSlots(sized, {})).toEqual({ filled: [], free: null });
        // ComfyUI and the images API are on the contract: four, as codex.
        for (const id of ['picture.comfyui', 'picture.openai']) {
            const generator = generatorOf(KINDS.get(id))!;
            expect(referenceSlots(generator, { image: 'p.picture' })).toEqual({ filled: [{ port: 'image', from: 'p.picture' }], free: 'image2' });
        }
    });

    it('finds the first free input in the patch as it is now', () => {
        const m = model(['node gen picture.codex', 'node p picture.file', 'wire p.picture -> gen.image']);
        expect(freeImageInput(m, 'gen', codex)).toBe('image2');
        expect(freeImageInput(model(['node gen my.paint', 'node p picture.file', 'wire p.picture -> gen.image']), 'gen', paint)).toBeNull();
    });
});

describe('a card inside a group whose ports feed its picture inputs', () => {
    // `in image value picture -> gen.image`: the group's port, wired outside, feeds gen.image inside.
    const fed = new Map([['image', 'outer.picture']]);

    it('shows an input fed from outside as a filled slot, from outside: no wire of its own to take away', () => {
        expect(referenceSlots(codex, {}, fed)).toEqual({ filled: [{ port: 'image', from: 'outer.picture', outside: true }], free: 'image2' });
        // The port wired to nothing outside: still not free (the engine refuses a wire into it).
        expect(referenceSlots(paint, {}, new Map([['image', null]]))).toEqual({ filled: [{ port: 'image', from: null, outside: true }], free: null });
    });

    it('never offers such an input as free, and going back leaves it alone', () => {
        const m = model(['node gen picture.codex prompt="a ship"']);
        expect(freeImageInput(m, 'gen', codex, new Set(fed.keys()))).toBe('image2');
        expect(freeImageInput(model(['node gen my.paint']), 'gen', paint, new Set(['image']))).toBeNull();
        const take = parseTake(`gen k at=1 kind=picture.codex in.prompt="a boat" in.image=picture:${H2}:9x9 out.picture=picture:${PIC}:9x9 via.image=photo.file:blob:${H2}`)!;
        const kind = KINDS.get('picture.codex');
        expect(goBackLines(take, m, new Set(), 'gen', kind, new Map(), undefined, new Set(['image']))).toEqual(['set gen.prompt "a boat"']);
    });
});

describe('the photo a card makes', () => {
    it('is named after the card, the next free name each time', () => {
        const m = model(['node gen picture.codex', 'node gen_ref picture.file']);
        const made = photoNodeLines(m, new Set(['gen_ref2']), 'gen', `blob:${H1}:a.png`, { x: 10.4, y: 20.6 });
        expect(made).toEqual({ id: 'gen_ref3', lines: [`node gen_ref3 picture.file file=blob:${H1}:a.png`, 'layout node gen_ref3 place x=10 y=21'] });
        expect(madeByCard(m, 'gen', 'gen_ref')).toBe(true);
        expect(madeByCard(model(['node gen_ref2 picture.file']), 'gen', 'gen_ref2')).toBe(true);
        expect(madeByCard(model(['node photo picture.file']), 'gen', 'photo')).toBe(false);
        expect(madeByCard(model(['node gen_ref audio.saw']), 'gen', 'gen_ref')).toBe(false);
        expect(madeByCard(model(['node gen_reference picture.file']), 'gen', 'gen_reference')).toBe(false);
    });

    it('goes to the left of the card, at its top, and under the photos there, never on another card', () => {
        const m = model(['node gen picture.codex'], ['node gen place x=600 y=100']);
        const first = referencePlace(m, 'gen');
        expect(first).toEqual({ x: 600 - PHOTO_CARD.width - 60, y: 100 });
        const two = model(['node gen picture.codex', 'node gen_ref picture.file'], ['node gen place x=600 y=100', `node gen_ref place x=${first.x} y=${first.y}`]);
        const second = referencePlace(two, 'gen');
        expect(second.x).toBe(first.x);
        expect(second.y).toBe(100 + PHOTO_CARD.height + 16);
        // Another card where the photo would go: under it.
        const crowded = model(['node gen picture.codex', 'node lfo ctl.lfo'], ['node gen place x=600 y=100', 'node lfo place x=300 y=80']);
        const placed = referencePlace(crowded, 'gen');
        const lfo = nodeSize(crowded, 'ctl.lfo', 'lfo');
        expect(placed.y).toBeGreaterThanOrEqual(80 + lfo.height);
    });
});

describe('taking a slot away', () => {
    const column = 600 - PHOTO_CARD.width - 60;
    const placed = (y = 100) => ['node gen place x=600 y=100', `node gen_ref place x=${column} y=${y}`];

    it('deletes a photo the card made that nothing else reads, with its wire and place, in one edit', () => {
        const m = model(['node gen picture.codex', 'node gen_ref picture.file', 'wire gen_ref.picture -> gen.image'], placed());
        expect(removeReferenceLines(m, 'gen', 'image')).toEqual(['del gen_ref', 'layout del gen_ref']);
        // Further down its column (a second photo, or one brought back): still the card's.
        expect(removeReferenceLines(model(['node gen picture.codex', 'node gen_ref picture.file', 'wire gen_ref.picture -> gen.image'], placed(500)), 'gen', 'image')).toEqual(['del gen_ref', 'layout del gen_ref']);
    });

    it('does not delete a photo for its name alone: one standing elsewhere, one something is wired into, one an output of the group leads from', () => {
        const lines = ['node gen picture.codex', 'node gen_ref picture.file', 'wire gen_ref.picture -> gen.image'];
        // A Photo someone made and named so, standing where they put it: only the wire goes.
        expect(removeReferenceLines(model(lines, ['node gen place x=600 y=100', 'node gen_ref place x=40 y=700']), 'gen', 'image')).toEqual(['unwire gen.image']);
        expect(removeReferenceLines(model(lines, ['node gen place x=600 y=100', `node gen_ref place x=${column} y=0`]), 'gen', 'image')).toEqual(['unwire gen.image']);
        expect(removeReferenceLines(model(lines), 'gen', 'image')).toEqual(['unwire gen.image']);
        // Its file wired from something.
        expect(removeReferenceLines(model([...lines, 'node words picture.file', 'wire words.said -> gen_ref.file'], placed()), 'gen', 'image')).toEqual(['unwire gen.image']);
        // An output of the group it is in leads from it: the engine would refuse its deletion.
        expect(removeReferenceLines(model(lines, placed()), 'gen', 'image', new Set(['gen_ref']))).toEqual(['unwire gen.image']);
    });

    it('only unwires a photo something else reads, or one the card did not make', () => {
        const shared = model(['node gen picture.codex', 'node gen_ref picture.file', 'node show picture.out', 'wire gen_ref.picture -> gen.image', 'wire gen_ref.picture -> show.picture']);
        expect(removeReferenceLines(shared, 'gen', 'image')).toEqual(['unwire gen.image']);
        const mine = model(['node gen picture.codex', 'node photo picture.file', 'wire photo.picture -> gen.image2']);
        expect(removeReferenceLines(mine, 'gen', 'image2')).toEqual(['unwire gen.image2']);
        expect(removeReferenceLines(mine, 'gen', 'image')).toEqual([]);
    });
});

describe('files', () => {
    it('takes PNG and JPEG, by type or by name', () => {
        expect(isPhotoFile({ type: 'image/png', name: 'x' })).toBe(true);
        expect(isPhotoFile({ type: 'image/jpeg', name: 'x' })).toBe(true);
        expect(isPhotoFile({ type: '', name: 'IMG_1.JPG' })).toBe(true);
        expect(isPhotoFile({ type: 'image/gif', name: 'x.gif' })).toBe(true);
        expect(isPhotoFile({ type: '', name: 'IMG_1.HEIC' })).toBe(true);
        expect(isPhotoFile({ type: 'image/svg+xml', name: 'x.svg' })).toBe(false);
        expect(isPhotoFile({ type: 'audio/wav', name: 'x.png' })).toBe(false);
        expect(photoFiles([new File(['x'], 'a.png', { type: 'image/png' }), new File(['x'], 'b.wav', { type: 'audio/wav' })]).map((f) => f.name)).toEqual(['a.png']);
        expect(photoFiles(null)).toEqual([]);
    });

    it('names a pasted picture', () => {
        expect(photoName({ name: 'image.png', type: 'image/png' })).toBe('pasted.png');
        expect(photoName({ name: '', type: 'image/jpeg' })).toBe('pasted.jpg');
        expect(photoName({ name: 'boat.jpg', type: 'image/jpeg' })).toBe('boat.jpg');
    });
});

const LINE = (key: string, prompt: string, extra = '') => `gen ${key} at=1796969738 seconds=0.217 kind=picture.codex in.prompt=${JSON.stringify(prompt)} in.image=picture:${H1}:48x32 in.image2=picture:- in.shape="wide" in.take=2 out.picture=picture:${PIC}:96x64 out.said="it, take 1" ${extra}`.trim();

describe('takes', () => {
    it('reads a result line: quoted words with spaces, the inputs, the picture, the files it came from', () => {
        const take = parseTake(LINE('k1', 'a red boat, at dusk', `via.image=gen_ref.file:blob:${H2}`))!;
        expect(take.key).toBe('k1');
        expect(take.inputs.get('prompt')).toBe('"a red boat, at dusk"');
        expect(takeWords(take)).toBe('a red boat, at dusk');
        expect(take.inputs.get('take')).toBe('2');
        expect(take.picture).toBe(PIC);
        expect(take.via.get('image')).toEqual({ node: 'gen_ref', hash: H2 });
        expect(parseTake('gen')).toBeNull();
        // A result with no picture is no take.
        expect(takesOf([{ head: 'result', rest: 'gen k at=1 out.picture=picture:-' }, { head: 'result', rest: LINE('k2', 'x') }, { head: 'ok', rest: '' }]).map((t) => t.key)).toEqual(['k2']);
    });

    it('dims a take whose photo is no longer beside the patch; a photo inside a group is left alone', () => {
        const take = parseTake(LINE('k', 'x', `via.image=gen_ref.file:blob:${H2}`))!;
        expect(takeGone(take, new Set([H2]))).toBeNull();
        expect(takeGone(take, new Set())).toBe('photo');
        expect(takeGone(parseTake(LINE('k', 'x', `via.image=box/photo.file:blob:${H2}`))!, new Set())).toBeNull();
        expect(takeGone(parseTake(LINE('k', 'x'))!, new Set())).toBeNull();
    });

    it('knows the take the node holds now: its words and numbers, and the files of its photos', () => {
        const take = parseTake(LINE('k', 'a boat', `via.image=gen_ref.file:blob:${H2}`))!;
        const now = (prompt: string, file = H2) => model([`node gen picture.codex prompt="${prompt}" shape="wide" take=2`, `node gen_ref picture.file file=blob:${file}:a.png`, 'wire gen_ref.picture -> gen.image']);
        const kind = KINDS.get('picture.codex');
        expect(takeIsCurrent(take, now('a boat'), 'gen', kind)).toBe(true);
        expect(takeIsCurrent(take, now('a ship'), 'gen', kind)).toBe(false);
        expect(takeIsCurrent(take, now('a boat', H1), 'gen', kind)).toBe(false);
        // Its file in another photo (going back made a new one): still the take shown.
        expect(takeIsCurrent(take, model(['node gen picture.codex prompt="a boat" shape="wide" take=2', `node gen_ref2 picture.file file=blob:${H2}:a.png`, 'wire gen_ref2.picture -> gen.image']), 'gen', kind)).toBe(true);
        // Made from a picture the input no longer has.
        expect(takeIsCurrent(take, model(['node gen picture.codex prompt="a boat" shape="wide" take=2']), 'gen', kind)).toBe(false);
    });

    it('a take made with no picture is not the one shown once a photo is wired in: it can be gone back to, which lets the photo go', () => {
        const without = parseTake(`gen k at=1 kind=picture.codex in.prompt="a boat" in.image=picture:- out.picture=picture:${PIC}:9x9`)!;
        const kind = KINDS.get('picture.codex');
        expect(takeIsCurrent(without, model(['node gen picture.codex prompt="a boat"']), 'gen', kind)).toBe(true);
        expect(takeIsCurrent(without, model(['node gen picture.codex prompt="a boat"', 'node gen_ref picture.file', 'wire gen_ref.picture -> gen.image']), 'gen', kind)).toBe(false);
        // Another kind now: not the one shown.
        expect(takeIsCurrent({ ...without, kind: 'picture.banana' }, model(['node gen picture.codex prompt="a boat"']), 'gen', kind)).toBe(false);
    });

    it('sees a take from its node\'s level: a via the engine names from the top is local when it is at that level, and not set from here when not', () => {
        const take = parseTake(`g/gen k at=1 kind=picture.codex in.image=picture:${H1}:9x9 in.image2=picture:${H1}:9x9 in.image3=picture:${H1}:9x9 out.picture=picture:${PIC}:9x9 via.image=g/photo.file:blob:${H2} via.image2=photo.file:blob:${H2} via.image3=g/h/photo.file:blob:${H2}`)!;
        const seen = localTake(take, 'g');
        expect([...seen.via.values()].map((via) => via.node)).toEqual(['photo', '/photo', '/g/h/photo']);
        expect(localTake(take, null)).toBe(take);
        // A photo at the level, whose file is gone: dimmed for it. One at another level is compared, not set.
        expect(takeGone(seen, new Set())).toBe('photo');
        const fixed = fixedInputs(seen, model(['node gen picture.codex']), 'gen', KINDS.get('picture.codex'), 'g');
        expect(fixed.map((input) => [input.port, input.source])).toEqual([['image2', { empty: true }], ['image3', { empty: true }]]);
    });
});

describe('going back to a take', () => {
    const kind = KINDS.get('picture.codex');
    const take = parseTake(LINE('k', 'a boat', `via.image=gen_ref.file:blob:${H2}`))!;

    it('sets the words and numbers, and the file of the photo it came from, after checking it is a picture.file', () => {
        const m = model(['node gen picture.codex prompt="a ship" take=5 shape="wide"', `node gen_ref picture.file file=blob:${H1}:b.png`, 'wire gen_ref.picture -> gen.image']);
        expect(goBackLines(take, m, new Set(), 'gen', kind, new Map([[H2, 'a.png']]))).toEqual([
            'set gen.prompt "a boat"',
            `set gen_ref.file blob:${H2}:a.png`,
            'set gen.take 2',
        ]);
    });

    it('does nothing when the node holds it already', () => {
        const m = model(['node gen picture.codex prompt="a boat" take=2 shape="wide"', `node gen_ref picture.file file=blob:${H2}:a.png`, 'wire gen_ref.picture -> gen.image']);
        expect(goBackLines(take, m, new Set(), 'gen', kind)).toEqual([]);
    });

    it('does not set a file on a via node that is no longer a picture.file: a new photo is wired in its place', () => {
        const m = model(['node gen picture.codex prompt="a boat" take=2 shape="wide"', 'node gen_ref picture.fill', 'wire gen_ref.picture -> gen.image'], ['node gen place x=600 y=0']);
        const lines = goBackLines(take, m, new Set(), 'gen', kind);
        expect(lines.some((line) => line.startsWith('set gen_ref.file'))).toBe(false);
        expect(lines).toEqual([
            `node gen_ref2 picture.file file=blob:${H2}`,
            expect.stringMatching(/^layout node gen_ref2 place x=-?\d+ y=-?\d+$/),
            'unwire gen.image',
            'wire gen_ref2.picture -> gen.image',
        ]);
    });

    it('does not change the file of a photo something else reads too: a new photo, wired in here only', () => {
        const m = model(['node gen picture.codex prompt="a boat" take=2 shape="wide"', 'node other picture.codex', `node gen_ref picture.file file=blob:${H1}:b.png`, 'wire gen_ref.picture -> gen.image', 'wire gen_ref.picture -> other.image']);
        const lines = goBackLines(take, m, new Set(), 'gen', kind);
        expect(lines.some((line) => line.startsWith('set gen_ref.file'))).toBe(false);
        expect(lines.filter((line) => !line.startsWith('layout'))).toEqual([
            `node gen_ref2 picture.file file=blob:${H2}`,
            'unwire gen.image',
            'wire gen_ref2.picture -> gen.image',
        ]);
        // Read by another card but holding the take's file already: only wired back here.
        const same = model(['node gen picture.codex prompt="a boat" take=2 shape="wide"', 'node other picture.codex', `node gen_ref picture.file file=blob:${H2}:a.png`, 'wire gen_ref.picture -> other.image']);
        expect(goBackLines(take, same, new Set(), 'gen', kind)).toEqual(['wire gen_ref.picture -> gen.image']);
    });

    it('brings a photo that was deleted back as a new node, wired in', () => {
        const m = model(['node gen picture.codex prompt="a boat" take=2 shape="wide"']);
        expect(goBackLines(take, m, new Set(), 'gen', kind).filter((line) => !line.startsWith('layout'))).toEqual([
            `node gen_ref picture.file file=blob:${H2}`,
            'wire gen_ref.picture -> gen.image',
        ]);
    });

    it('leaves a via inside a group alone, and an input a wire drives', () => {
        const inGroup = parseTake(LINE('k', 'a boat', `via.image=box/photo.file:blob:${H2}`))!;
        const m = model(['node gen picture.codex take=2 shape="wide"', 'node words text.join', 'wire words.text -> gen.prompt']);
        expect(goBackLines(inGroup, m, new Set(), 'gen', kind)).toEqual([]);
    });

    it('lets go of bytes the take was made without, and sets a followed input it was made from', () => {
        const kind: Kind = { id: 'k.bytes', dir: null, in: [{ name: 'data', flow: 'value', type: 'bytes' }, { name: 'beat', flow: 'value', type: 'number', default: 0, from: 'ctl.transport.beat' }], out: [{ name: 'picture', flow: 'value', type: 'picture' }], clock: 'job' };
        const take = parseTake(`gen k at=1 kind=k.bytes in.data=bytes:- in.beat=0 out.picture=picture:${PIC}:9x9`)!;
        const m = model([`node gen picture.codex data=blob:${H1}`]);
        expect(goBackLines(take, m, new Set(), 'gen', kind)).toEqual(['unset gen.data', 'set gen.beat 0']);
    });

    it('lets go of a reference the take was made without', () => {
        const without = parseTake(`gen k at=1 kind=picture.codex in.prompt="a boat" in.image=picture:- out.picture=picture:${PIC}:9x9`)!;
        const m = model(['node gen picture.codex prompt="a boat"', 'node gen_ref picture.file', 'wire gen_ref.picture -> gen.image']);
        expect(goBackLines(without, m, new Set(), 'gen', kind)).toEqual(['unwire gen.image']);
    });
});

describe('the sizes the layout counts', () => {
    it('counts the slot row only for a kind that takes pictures, and the takes row for a job', () => {
        const size = (kind: string) => nodeSize(model([`node gen ${kind}`]), kind, 'gen');
        const base = size('my.sized').height;
        expect(size('my.paint').height).toBe(base + PICTURE_SLOT_ROW);
        expect(size('picture.comfyui').height).toBe(base + PICTURE_SLOT_ROW);
        expect(size('picture.openai').height).toBe(base + PICTURE_SLOT_ROW);
        expect(size('picture.codex').height).toBe(base + PICTURE_SLOT_ROW);
        expect(PICTURE_TAKES_ROW).toBe(48);
        // A reference wired in takes no socket row: its socket is its slot.
        const wired = nodeSize(model(['node gen picture.codex', 'node p picture.file', 'wire p.picture -> gen.image']), 'picture.codex', 'gen');
        expect(wired.height).toBe(size('picture.codex').height);
        expect(nodeSize(model([]), 'picture.file')).toEqual(PHOTO_CARD);
    });
});

describe('judging a take', () => {
    const kind = KINDS.get('picture.codex')!;
    const now = (entries: Array<[string, string | null]>) => new Map(entries);

    it('compares each input going back cannot set with what it holds now, exactly, and calls one not known changed', () => {
        const take = parseTake(`gen k at=1 kind=picture.codex in.prompt="a boat" in.take=2 in.image=picture:${H1}:9x9 out.picture=picture:${PIC}:9x9`)!;
        const m = model(['node gen picture.codex', 'node up picture.codex', 'node knob ctl.lfo', 'node words picture.file', 'wire up.picture -> gen.image', 'wire knob.value -> gen.take', 'wire words.said -> gen.prompt']);
        const fixed = fixedInputs(take, m, 'gen', kind);
        expect(fixed.map((input) => [input.port, input.source])).toEqual([
            ['prompt', { out: { ref: 'words.said', how: 'value' } }],
            ['take', { out: { ref: 'knob.value', how: 'value' } }],
            ['image', { out: { ref: 'up.picture', how: 'hash' } }],
        ]);
        const all = now([['value:words.said', '"a boat"'], ['value:knob.value', '2'], ['hash:up.picture', H1]]);
        expect(judgeTake(take, kind, fixed, all, new Set())).toBeNull();
        expect(judgeTake(take, kind, fixed, now([...all, ['hash:up.picture', H2]]), new Set())).toBe('changed');
        expect(judgeTake(take, kind, fixed, now([...all, ['value:knob.value', '3']]), new Set())).toBe('changed');
        expect(judgeTake(take, kind, fixed, now([...all, ['value:words.said', '"a ship"']]), new Set())).toBe('changed');
        // A read that could not be had: not guessed.
        expect(judgeTake(take, kind, fixed, now([...all, ['hash:up.picture', null]]), new Set())).toBe('changed');
        // A number past the input's range is clamped as the engine clamps it.
        // A number past the input's range is held to it, as the engine does before the kind sees it (`take` is 0 to 16777215).
        const low = parseTake(`gen k at=1 kind=picture.codex in.take=0 out.picture=picture:${PIC}:9x9`)!;
        const lowFixed = fixedInputs(low, m, 'gen', kind);
        expect(judgeTake(low, kind, lowFixed, now([['value:knob.value', '-3']]), new Set())).toBeNull();
        expect(judgeTake(low, kind, lowFixed, now([['value:knob.value', '0.5']]), new Set())).toBe('changed');
    });

    it('a group\'s port feeding an input: a value set on the group is compared as written, and a picture fed now where none was is changed', () => {
        const take = parseTake(`gen k at=1 kind=picture.codex in.prompt="a boat" in.image=picture:- out.picture=picture:${PIC}:9x9`)!;
        const m = model(['node gen picture.codex']);
        const outside = new Map([['prompt', { value: '"a boat"' }], ['image', { wire: 'photo.picture' }]] as const);
        const fixed = fixedInputs(take, m, 'gen', kind, 'g', outside);
        expect(fixed.map((input) => [input.port, input.source])).toEqual([['prompt', { value: '"a boat"' }], ['image', { out: { ref: 'photo.picture', how: 'hash' } }]]);
        expect(judgeTake(take, kind, fixed, now([['hash:photo.picture', H1]]), new Set())).toBe('changed');
        expect(judgeTake(take, kind, fixed, now([['hash:photo.picture', '-']]), new Set())).toBeNull();
        // Not known how the group's port is fed (its inside not read): changed, not guessed.
        expect(judgeTake(take, kind, fixedInputs(take, m, 'gen', kind, 'g', new Map([['image', { unknown: true }]])), now([]), new Set())).toBe('changed');
    });
});
