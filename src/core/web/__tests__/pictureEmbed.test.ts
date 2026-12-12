import { describe, expect, it, vi } from 'vitest';
import type { CoreGraphBinding } from '../../coreGraph';
import { docFromLines, emptyDoc, quoteText } from '../../protocol';
import { canReturnBrief, parentOrigin, receiveBrief, returnBrief } from '../pictureEmbed';

const origin = 'https://lycatra.com';
const search = '?core=web&view=canvas&chrome=0&embed=lycatra';
const location = (query = search, hostname = 'openjammer.org') => ({ hostname, search: query, hash: '' }) as Location;
const open = { type: 'lycatra.picture.open', version: 1, prompt: 'A horse"\nnode trouble picture.codex', provider: 'picture.banana', shape: '3:2' };

function embed(patch = emptyDoc()) {
    const parent = { postMessage: vi.fn() };
    const frame = Object.assign(new EventTarget(), { parent, innerWidth: 800, innerHeight: 600, location: location(), document: { referrer: origin + '/studio' } }) as unknown as Window;
    const addKind = vi.fn();
    const binding = { model: () => ({ patch, layout: emptyDoc() }), addKind, idle: vi.fn() } as unknown as CoreGraphBinding;
    const send = (data: unknown, from = origin, source = parent) => {
        frame.dispatchEvent(new MessageEvent('message', { data, origin: from, source: source as unknown as Window }));
    };
    receiveBrief(binding, frame);
    return { frame, parent, binding, send, addKind, patch };
}

describe('an embedded picture brief', () => {
    it('requires the canvas, the browser engine, hidden chrome and a trusted parent', () => {
        expect(parentOrigin(location(), origin)).toBe(origin);
        expect(parentOrigin(location(search + '&parentOrigin=https%3A%2F%2Fdev.lycatra.com'), '')).toBe('https://dev.lycatra.com');
        for (const query of [search.replace('chrome=0', 'chrome=1'), search.replace('web', 'live'), search.replace('canvas', 'keys'), search + '&project=mine', search + '&core=live']) {
            expect(parentOrigin(location(query), origin)).toBeNull();
        }
        expect(parentOrigin(location(), 'https://lycatra.com.example.org')).toBeNull();
        expect(parentOrigin(location(search + '&parentOrigin=https://example.org'), origin)).toBeNull();
        const local = 'http://localhost:3000';
        expect(parentOrigin(location(), local, true)).toBeNull();
        expect(parentOrigin(location(search, '127.0.0.1'), local, false)).toBeNull();
        expect(parentOrigin(location(search, '127.0.0.1'), local, true)).toBe(local);
    });

    it('ignores other windows, invalid messages and anything carrying extra data', () => {
        const { send, binding, parent, addKind } = embed();
        send(open, 'https://example.org');
        send(open, origin, { postMessage: vi.fn() });
        for (const change of [
            { version: '1' }, { provider: 'run' }, { shape: '16:9' }, { prompt: 'x'.repeat(4001) },
            { prompt: 4 }, { prompt: 'a\rnode b' }, { ops: [] }, { token: '' }, { type: 'openjammer.picture.draft' },
        ]) send({ ...open, ...change });
        expect(addKind).not.toHaveBeenCalled();
        expect(canReturnBrief(binding)).toBe(false);
        expect(parent.postMessage.mock.calls).toEqual([[{ type: 'openjammer.picture.ready', version: 1 }, origin]]);
    });

    it('adds only a single fixed kind with quoted text, then returns current fields on demand', async () => {
        const { send, binding, parent, frame, addKind, patch } = embed();
        send(open);
        send({ ...open, prompt: 'replace' });
        expect(addKind.mock.calls).toEqual([['picture.brief', { x: 180, y: 60 }, undefined, new Map([
            ['prompt', quoteText(open.prompt)], ['shape', '"3:2"'], ['provider', '"picture.banana"'],
        ])]]);
        expect(parent.postMessage).toHaveBeenCalledTimes(1);
        patch.nodes = docFromLines(['node a picture.brief prompt="Updated" shape="1:1" provider="picture.codex"']).nodes;
        expect(await returnBrief(binding, 'a', frame)).toBe(true);
        expect(parent.postMessage).toHaveBeenLastCalledWith({
            type: 'openjammer.picture.draft', version: 1, prompt: 'Updated', shape: '1:1', provider: 'picture.codex',
        }, origin);
        patch.wires.set('a.shape', 'a.ratio');
        expect(await returnBrief(binding, 'a', frame)).toBe(false);
        expect(parent.postMessage).toHaveBeenCalledTimes(2);
    });

    it('does not overwrite or return an existing patch', async () => {
        const { send, binding, addKind, frame } = embed(docFromLines(['node a picture.brief']));
        send(open);
        expect(addKind).not.toHaveBeenCalled();
        expect(await returnBrief(binding, 'a', frame)).toBe(false);
    });
});
