/** Who pays: what is read from a paste, and the way through OpenRouter's window. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountFrom, remembered, SIGNED_IN_CHANNEL, signIn, signInAtOpenRouter, signInWithChatGpt, signOut, useAccount } from '../account';

const KEY = '0123456789abcdef0123456789';

describe('what a person pasted', () => {
    it.each([
        [`sk-ant-${KEY}`, 'claude'],
        [`sk-or-v1-${KEY}`, 'openrouter'],
        [` sk-proj-${KEY}\n`, 'openai'],
    ])('%s is an account of its service', (text, service) => {
        expect(accountFrom(text)).toMatchObject({ service, key: text.trim() });
    });

    it('is a server of their own when it is an address and a model', () => {
        expect(accountFrom('http://localhost:11434/v1/ qwen3')).toEqual({ service: 'own', url: 'http://localhost:11434/v1', model: 'qwen3', key: '' });
        expect(accountFrom('http://localhost:11434/v1')).toBeNull();
    });

    it.each(['', 'hello', 'sk-short', `sk-or-${KEY} and more`])('%j is none', (text) => {
        expect(accountFrom(text)).toBeNull();
    });
});

describe('signing in at OpenRouter', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('opens its window, and trades only the code that came back for this very sign-in', async () => {
        const opened = vi.fn();
        vi.stubGlobal('open', opened);
        const asked = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ key: 'sk-or-v1-new' })));
        vi.stubGlobal('fetch', asked);

        const signedIn = signInAtOpenRouter();
        await vi.waitFor(() => expect(opened).toHaveBeenCalled());
        const address = new URL(opened.mock.calls[0]![0] as string);
        expect(address.origin).toBe('https://openrouter.ai');
        const state = new URL(address.searchParams.get('callback_url')!).searchParams.get('state')!;

        const channel = new BroadcastChannel(SIGNED_IN_CHANNEL);
        channel.postMessage({ state: 'another sign-in', code: 'theirs' });
        channel.postMessage({ state, code: 'ours' });
        expect(await signedIn).toMatchObject({ service: 'openrouter', key: 'sk-or-v1-new' });
        channel.close();

        const sent = JSON.parse(asked.mock.calls[0]![1].body as string) as { code: string; code_verifier: string };
        expect(sent.code).toBe('ours');
        // The window got the hash of the secret, never the secret.
        const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sent.code_verifier)));
        expect(address.searchParams.get('code_challenge')).toBe(Buffer.from(hash).toString('base64url'));
        expect(address.href).not.toContain(sent.code_verifier);
    });

    it('ends when the person walks away from it', async () => {
        vi.stubGlobal('open', vi.fn());
        const stop = new AbortController();
        const signedIn = signInAtOpenRouter(stop.signal);
        stop.abort();
        await expect(signedIn).rejects.toMatchObject({ name: 'AbortError' });
    });
});

describe('a ChatGPT plan in the desktop app', () => {
    const desktop = (says: Record<string, unknown>) => {
        const invoke = vi.fn(async (command: string) => says[command]);
        vi.stubGlobal('__TAURI__', { core: { invoke } });
        return invoke;
    };
    const models = (...slugs: string[]) => vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ models: slugs.map((slug) => ({ slug, visibility: slug.startsWith('hidden') ? 'hide' : 'list' })) })));
    afterEach(() => {
        vi.unstubAllGlobals();
        localStorage.clear();
        useAccount.setState({ account: null });
    });

    it('is an account without a key, on a model the plan has, and the next launch knows it', async () => {
        desktop({ chatgpt_sign_in: true, chatgpt_token: 'a1' });
        models('hidden-1', 'gpt-small', 'gpt-other');
        const account = { service: 'chatgpt', key: '', model: 'gpt-small' };
        expect(await signInWithChatGpt(new AbortController().signal)).toEqual({ account, first: true });
        expect(await remembered()).toEqual(account);
        expect(JSON.stringify(localStorage)).not.toContain('a1');
    });

    it('is not remembered once it is over, and a page has none', async () => {
        desktop({ chatgpt_token: null });
        expect(await remembered()).toBeNull();
        vi.unstubAllGlobals();
        expect(await remembered()).toBeNull();
    });

    it('stops the wait for the browser when the person walks away', async () => {
        const invoke = desktop({ chatgpt_sign_in: false });
        const away = new AbortController();
        const signedIn = signInWithChatGpt(away.signal);
        away.abort();
        await expect(signedIn).rejects.toMatchObject({ name: 'AbortError' });
        expect(invoke).toHaveBeenCalledWith('chatgpt_stop');
    });

    it('is signed out here at once, and in the desktop app', async () => {
        const invoke = desktop({});
        signIn({ service: 'chatgpt', key: '', model: 'm' });
        const out = signOut();
        expect(useAccount.getState().account).toBeNull();
        await out;
        expect(invoke).toHaveBeenCalledWith('chatgpt_sign_out');
    });
});
