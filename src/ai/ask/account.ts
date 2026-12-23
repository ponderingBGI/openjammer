/**
 * Who pays for an ask, and only that: the person's own account at a service,
 * held in memory while the app is open.
 *
 * The key is never written anywhere by Openjammer. In a browser that has a
 * password manager the page can offer it there (`PasswordCredential`), where
 * the browser asks the person and keeps it; the next ask gets it back from
 * there without a word.
 */

import { create } from 'zustand';
import { openExternal } from '../tauri';

/** Where an ask goes: `claude` a Claude API key, the others by the Responses API at their address. */
export type Service = 'openrouter' | 'claude' | 'openai' | 'own';

export interface Account {
    service: Service;
    key: string;
    model: string;
    /** The address of a server of the person's own (`own`). */
    url?: string;
}

/** The model each service starts with. */
const MODELS: Record<Exclude<Service, 'own'>, string> = {
    openrouter: 'anthropic/claude-opus-5.6',
    claude: 'claude-opus-5-6',
    openai: 'gpt-6.2-sol',
};

export const SERVICE_NAMES: Record<Service, string> = { openrouter: 'OpenRouter', claude: 'Claude', openai: 'OpenAI', own: 'Your server' };

export const useAccount = create<{ account: Account | null }>(() => ({ account: null }));

/**
 * What a person pasted, read as an account: a key says by itself whose it is,
 * and an address (`http://localhost:11434/v1 model`) is a server of their own.
 */
export function accountFrom(pasted: string): Account | null {
    const text = pasted.trim();
    if (/^https?:\/\//.test(text)) {
        const [url, model, key = ''] = text.split(/\s+/);
        return URL.canParse(url!) && model ? { service: 'own', url: url!.replace(/\/+$/, ''), model, key } : null;
    }
    if (/\s/.test(text)) return null;
    const service: Exclude<Service, 'own'> | null = text.startsWith('sk-ant-') ? 'claude' : text.startsWith('sk-or-') ? 'openrouter' : text.startsWith('sk-') ? 'openai' : null;
    return service && text.length > 20 ? { service, key: text, model: MODELS[service] } : null;
}

export function signIn(account: Account): void {
    useAccount.setState({ account });
}

export function signOut(): void {
    useAccount.setState({ account: null });
    // Not handed over again by itself at the next ask.
    void navigator.credentials?.preventSilentAccess?.().catch(() => {});
}

// ---- the browser's own password manager ------------------------------------------

interface PasswordCredentialLike extends Credential {
    password: string;
}
type PasswordCredentialClass = new (data: { id: string; name: string; password: string }) => PasswordCredentialLike;

const passwordCredential = () => (globalThis as { PasswordCredential?: PasswordCredentialClass }).PasswordCredential;

/** Offer the key to the browser's password manager, once it is known to work. The browser asks the person. */
export async function offerToRemember(account: Account): Promise<void> {
    const Credential = passwordCredential();
    if (!Credential || account.service === 'own') return;
    await navigator.credentials.store(new Credential({ id: SERVICE_NAMES[account.service], name: 'Openjammer', password: account.key })).catch(() => {});
}

/** The account the browser keeps for this page, if the person let it hand it over without asking. */
export async function remembered(): Promise<Account | null> {
    if (!passwordCredential()) return null;
    const found = (await navigator.credentials.get({ password: true, mediation: 'silent' } as CredentialRequestOptions).catch(() => null)) as PasswordCredentialLike | null;
    return found?.password ? accountFrom(found.password) : null;
}

// ---- one click at OpenRouter ---------------------------------------------------------

/** Where OpenRouter sends the person back to (`public/signed-in.html`), and the channel that page speaks on. */
const RETURN_PAGE = '/signed-in.html';
export const SIGNED_IN_CHANNEL = 'openjammer-signed-in';
/** How long a sign-in window may stay open. */
const SIGN_IN_WAIT_MS = 10 * 60_000;

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const secret = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

/**
 * Sign in at OpenRouter in a window of its own: the person says yes there, the
 * window closes itself, and the account is here. Nothing on the canvas waits
 * for it. The page never sees their password, and the code that comes back is
 * worth nothing without the secret this page kept.
 *
 * The desktop app has no address a browser can come back to: there OpenRouter
 * shows the code, and `typed` gives it once the person pasted it.
 */
export async function signInAtOpenRouter(signal?: AbortSignal, typed?: Promise<string>): Promise<Account> {
    const verifier = secret();
    const state = secret();
    const back = new URL(RETURN_PAGE, location.origin);
    back.searchParams.set('state', state);
    const channel = new BroadcastChannel(SIGNED_IN_CHANNEL);
    try {
        const code = new Promise<string>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('The sign-in was not finished.')), SIGN_IN_WAIT_MS);
            const stop = () => {
                clearTimeout(timer);
                reject(new DOMException('Stopped', 'AbortError'));
            };
            if (signal?.aborted) stop();
            signal?.addEventListener('abort', stop, { once: true });
            channel.onmessage = ({ data }: MessageEvent<{ state?: string; code?: string }>) => {
                if (data?.state !== state) return;
                clearTimeout(timer);
                if (data.code) resolve(data.code);
                else reject(new Error('OpenRouter did not let Openjammer in.'));
            };
            void typed?.then(resolve);
        });
        // Walked away from before anybody waits for the code: that is no error.
        code.catch(() => {});
        // The hash takes no time worth naming, so the click still counts as the person's when the window opens.
        const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
        signal?.throwIfAborted();
        const address = new URL('https://openrouter.ai/auth');
        address.search = new URLSearchParams({ ...(typed ? { key_label: 'Openjammer' } : { callback_url: back.href }), code_challenge: challenge, code_challenge_method: 'S256' }).toString();
        if (typed) void openExternal(address.href);
        else window.open(address.href, '_blank', 'noopener,popup,width=520,height=720');
        const answer = await fetch('https://openrouter.ai/api/v1/auth/keys', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: (await code).trim(), code_verifier: verifier, code_challenge_method: 'S256' }),
            signal,
        });
        const { key } = (await answer.json().catch(() => ({}))) as { key?: string };
        if (!answer.ok || !key) throw new Error('OpenRouter did not give a key.');
        return { service: 'openrouter', key, model: MODELS.openrouter };
    } finally {
        channel.close();
    }
}
