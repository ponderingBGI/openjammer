/** What was heard, for an assistant that hears and for one that does not. */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- what a program writes, read word by word
type Line = Record<string, any>;

/** The app, with a Codex that uses `edit` once and then says what it did. */
function app(here: string[]) {
    let tell: (payload: Line) => void = () => {};
    const did: Array<[string, Line]> = [];
    const write = (id: number, line: Line) => tell({ id, line });
    vi.stubGlobal('__TAURI__', {
        core: {
            invoke: async (command: string, args: Line = {}) => {
                did.push([command, args]);
                if (command === 'assistant_state') return { here, folder: null, unasked: false };
                if (command === 'assistant_open') return { id: 1, on: false };
                if (command === 'assistant_answer') {
                    write(1, { method: 'item/agentMessage/delta', params: { delta: 'The bass is softer now.' } });
                    write(1, { method: 'turn/completed', params: { turn: { status: 'completed', error: null } } });
                }
                const { id, method } = args.line ?? {};
                if (method === 'initialize') write(1, { id, result: {} });
                if (method === 'thread/start') write(1, { id, result: { thread: { id: 't' } } });
                if (method === 'turn/start') {
                    write(1, { id, result: { turn: { id: 'u' } } });
                    tell({ id: 1, call: 7, name: 'edit', args: { lines: ['set bass.level 0.4'] } });
                }
                return null;
            },
        },
        event: { listen: async (_: string, handler: (event: { payload: Line }) => void) => ((tell = (payload) => handler({ payload })), () => {}) },
    });
    return did;
}

let ears: typeof import('../ears');
beforeEach(async () => {
    vi.resetModules();
    ears = await import('../ears');
});
afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
});

const run = vi.fn(async () => ({ ok: true, text: 'done', touched: ['bass'] }));
const mend = { asked: 'make the bass softer', system: 'How it works.', patch: 'node bass synth.bass', tools: [{ name: 'edit' as const, description: 'Edits.', parameters: { type: 'object' as const, properties: {}, additionalProperties: false as const } }], run };
const answer = { ok: true, text: 'Bars 1 to 4.', touched: [], sound: { url: 'data:audio/wav;base64,AAAA', about: 'Bars 1 to 4.', mend } };

it('has somebody with ears put the sound right, with the tools for it, and says what they did', async () => {
    const did = app(['codex']);
    const { text, sound } = await ears.heardBy(undefined, answer);
    expect(run).toHaveBeenCalledWith('edit', { lines: ['set bass.level 0.4'] });
    expect(text).toContain('The bass is softer now.');
    expect(sound).toBeUndefined();
    const opened = did.find(([command]) => command === 'assistant_open')![1];
    expect(opened).toMatchObject({ who: 'codex', begin: 'job', level: 'high' });
    expect(JSON.stringify(did)).toContain('make the bass softer');
});

it('gives one that hears the sound itself, to mend with its own hands', async () => {
    app(['codex']);
    const { text, sound } = await ears.heardBy('You hear it.', answer);
    expect(sound).toBe(answer.sound.url);
    expect(text).toContain('mend it yourself');
});

it('says so where nobody has ears', async () => {
    app(['claude']);
    expect((await ears.heardBy(undefined, answer)).text).toContain('Nobody here with ears');
});
