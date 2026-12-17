/**
 * Studio's choices: which generator nodes it shows and which one, the kind a
 * new generator is (the first allowed, ChatGPT before Gemini), where it goes
 * and the one edit that adds it, the next take Make asks for, and a take's
 * file name.
 */

import { describe, expect, it } from 'vitest';
import { generatorPlace, kindAllowed, newGeneratorKind, newGeneratorLines, shownNode, studioKinds, studioNodes, takeFileName } from '../studio';
import { nextTake, parseTake } from '../pictureRefs';
import { docFromLines, type Kind } from '../protocol';
import type { CoreModel } from '../projection';
import shipped from './fixtures/kinds.json';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
const kindsWith = (changes: Record<string, Partial<Kind>>) => new Map([...KINDS].map(([id, kind]) => [id, { ...kind, ...(changes[id] ?? {}) }]));
const model = (patch: string[], layout: string[] = []): CoreModel => ({ kinds: KINDS, patch: docFromLines(patch), layout: docFromLines(layout) });

describe('which kind a new generator is', () => {
    it('offers ChatGPT, then Gemini, then the others as the mark lists them', () => {
        const ids = studioKinds(KINDS.values()).map((kind) => kind.id);
        expect(ids.slice(0, 2)).toEqual(['picture.codex', 'picture.banana']);
        expect(ids).toContain('picture.openai');
    });

    it('is the first allowed one: a worker not allowed is passed over', () => {
        const kinds = kindsWith({ 'picture.codex': { allowed: false }, 'picture.banana': { allowed: true } });
        expect(newGeneratorKind(kinds.values())).toEqual({ kind: expect.objectContaining({ id: 'picture.banana' }), allowed: true });
        const both = kindsWith({ 'picture.codex': { allowed: true }, 'picture.banana': { allowed: true } });
        expect(newGeneratorKind(both.values())?.kind.id).toBe('picture.codex');
    });

    it('with none allowed, is the first there is, not allowed (Studio shows its Allow)', () => {
        const none = new Map([...KINDS].map(([id, kind]) => [id, kind.worker ? { ...kind, allowed: false } : kind]));
        const generators = studioKinds(none.values());
        // Every shipped generator has a worker: none is allowed.
        expect(generators.every((kind) => !kindAllowed(kind))).toBe(true);
        expect(newGeneratorKind(none.values())).toEqual({ kind: expect.objectContaining({ id: 'picture.codex' }), allowed: false });
    });

    it('is null when the engine has no generator kind (a page)', () => {
        expect(newGeneratorKind([...KINDS.values()].filter((kind) => !kind.id.startsWith('picture.')))).toBeNull();
    });

    it('a kind with no worker needs no allowing', () => {
        expect(kindAllowed({})).toBe(true);
        expect(kindAllowed({ worker: 'python3 worker.py' })).toBe(true);
        expect(kindAllowed({ worker: 'python3 worker.py', allowed: false })).toBe(false);
    });
});

describe('which node Studio shows', () => {
    it('lists the generators at the top of the patch, in its order, and nothing else', () => {
        const patch = docFromLines(['node osc audio.osc', 'node b picture.banana', 'node photo picture.file', 'node a picture.codex']);
        expect(studioNodes(patch, KINDS)).toEqual(['b', 'a']);
    });

    it('shows the one chosen while it is there, else the first', () => {
        expect(shownNode(['b', 'a'], 'a')).toBe('a');
        expect(shownNode(['b', 'a'], 'gone')).toBe('b');
        expect(shownNode(['b', 'a'], null)).toBe('b');
        expect(shownNode([], 'a')).toBeNull();
    });
});

describe('adding a generator', () => {
    it('is one node line with its inputs set, and its place, right of everything', () => {
        const at = model(['node osc audio.osc', 'node gen picture.codex'], ['node osc place x=100 y=300', 'node gen place x=400 y=120']);
        const place = generatorPlace(at);
        expect(place.y).toBe(120);
        expect(place.x).toBeGreaterThan(400 + 300);
        const { id, lines } = newGeneratorLines(at, 'picture.codex', { prompt: '"a boat"', shape: '"wide"' }, new Set(), place);
        expect(id).toBe('codex');
        expect(lines).toEqual([`node codex picture.codex prompt="a boat" shape="wide"`, `layout node codex place x=${place.x} y=${place.y}`]);
    });

    it('takes a name no node has and no edit on its way claimed', () => {
        const at = model(['node codex picture.codex']);
        expect(newGeneratorLines(at, 'picture.codex', {}, new Set(['codex2']), { x: 0, y: 0 }).id).toBe('codex3');
    });

    it('on an empty paper, goes near the top left', () => {
        expect(generatorPlace(model([]))).toEqual({ x: 120, y: 80 });
    });
});

describe('the next take', () => {
    const take = (n: number) => parseTake(`gen k${n} kind=picture.codex in.prompt="a boat" in.take=${n} out.picture=picture:${'a'.repeat(64)}:8x8`)!;

    it('is one past the node and every take it made, so a new picture is made', () => {
        expect(nextTake(1, [], { name: 'take' })).toBe(2);
        expect(nextTake(1, [take(1), take(5), take(3)], { name: 'take' })).toBe(6);
        expect(nextTake(7, [take(1)], { name: 'take' })).toBe(8);
    });

    it('goes back to the least past the most the port takes', () => {
        expect(nextTake(16, [], { name: 'take', min: 0, max: 16 })).toBe(0);
    });
});

describe("a take's file name", () => {
    it('is its first words and its number', () => {
        const take = parseTake(`gen k kind=picture.codex in.prompt="A Red Boat, at dawn!" out.picture=picture:${'b'.repeat(64)}:8x8`)!;
        expect(takeFileName(take, 3)).toBe('a-red-boat-at-dawn-3.png');
        const none = parseTake(`gen k kind=picture.codex out.picture=picture:${'b'.repeat(64)}:8x8`)!;
        expect(takeFileName(none, 1)).toBe('picture-1.png');
    });
});
