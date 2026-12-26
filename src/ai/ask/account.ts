/**
 * Who pays for an ask, and only that: the person's own account at a service,
 * held in memory while the app is open.
 *
 * The key is never written anywhere by Openjammer. In a browser that has a
 * password manager the page can offer it there (`PasswordCredential`), where
 * the browser asks the person and keeps it; the next ask gets it back from
 * there without a word.
 *
 * A ChatGPT plan has no key. The desktop app signs the person in and hands out
 * a token for each request (`src-tauri/src/chatgpt.rs`); a page cannot.
 */

import { create } from 'zustand';
import { useModels, type Level, type Model } from '../assistant/models';
import { programOf } from '../assistant/programs';
import { getInvoke, isTauri, openExternal } from '../tauri';

/**
 * Where an ask goes: `claude` a Claude API key, `claudecode`, `codex`, `pi`
 * and `antigravity` the person's own program of that name (`../assistant/`), the others by the
 * Responses API at their address.
 */
/** A program of the person's own. */
export type OwnProgram = 'claudecode' | 'codex' | 'pi' | 'antigravity';
export type Service = 'openrouter' | 'claude' | 'openai' | 'chatgpt' | 'own' | OwnProgram;

export interface Account {
    service: Service;
    /** Empty for a ChatGPT plan, and for a program of the person's, which is signed in by itself. */
    key: string;
    /** Empty for the one a program of the person's uses by itself. */
    model: string;
    /** The address of a server of the person's own (`own`). */
    url?: string;
}

/** The model each service starts with. */
const MODELS: Record<Exclude<Service, 'own'>, string> = {
    openrouter: 'anthropic/claude-opus-5.6',
    claude: 'claude-opus-5-6',
    openai: 'gpt-6.2-sol',
    chatgpt: 'gpt-6.2-sol',
    claudecode: 'opus',
    // The one that hears what is said itself.
    codex: 'gpt-6.3-astra',
    pi: '',
    antigravity: 'gemini-4-neon',
};

export const SERVICE_NAMES: Record<Service, string> = { openrouter: 'OpenRouter', claude: 'Claude', openai: 'OpenAI', chatgpt: 'Using ChatGPT plan', own: 'Your server', claudecode: 'Claude Code', codex: 'Codex', pi: 'Pi', antigravity: 'Antigravity' };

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

/** The program of the person's that does the asking, kept for the next launch: there is no secret in it. */
const ASSISTANT = 'openjammer.assistant';
const isAssistant = (service: string | null): service is OwnProgram => ['claudecode', 'codex', 'pi', 'antigravity'].includes(service ?? '');

/** What is known of the models before a program has listed its own (`assistant/models.ts`). */
const FIRST: Partial<Record<Service, readonly Model[]>> = {
    claudecode: [{ id: 'opus', name: 'Opus' }, { id: 'sonnet', name: 'Sonnet' }, { id: 'haiku', name: 'Haiku' }],
    codex: [{ id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' }, { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol' }],
    antigravity: [{ id: 'gemini-4-neon', name: 'Gemini Neon', levels: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }, { id: 'xhigh', name: 'XHigh' }] }],
};

/** The models a program of theirs can run on. */
export const modelsOf = (service: Service): readonly Model[] => useModels.getState().of[programOf(service)!] ?? FIRST[service] ?? NONE;
const NONE: readonly Model[] = [];

/** What a person calls the model of an account. */
export const modelName = ({ service, model }: Account): string => modelsOf(service).find(({ id }) => id === model)?.name ?? (model || `The one ${SERVICE_NAMES[service]} is set to`);

/** The levels of reasoning the model of an account has. */
export const levelsOf = ({ service, model }: Account): readonly Level[] => modelsOf(service).find(({ id }) => id === model)?.levels ?? NO_LEVELS;
const NO_LEVELS: readonly Level[] = [];
/** Where nobody chose: they are playing, and wait for it. */
const QUICK = 'low';
const levelKey = ({ service, model }: Account) => `${ASSISTANT}.${service}.level.${model}`;

/** The one it thinks at: chosen for this model, or a quick one. Empty where the program is left to what it is set to. */
export function levelOf(account: Account): string {
    const chosen = localStorage.getItem(levelKey(account));
    const levels = levelsOf(account);
    if (!levels.length) return '';
    return [chosen, QUICK].find((level) => levels.some(({ id }) => id === level)) ?? levels[0]!.id;
}

/** Have this model think so long from now on. */
export function thinkAt(account: Account, level: string): void {
    localStorage.setItem(levelKey(account), level);
    signIn({ ...account });
}

const programAccount = (service: OwnProgram): Account => {
    const chosen = localStorage.getItem(`${ASSISTANT}.${service}`);
    // One that is offered no more gives way to the first.
    const gone = chosen && useModels.getState().of[programOf(service)!]?.every(({ id }) => id !== chosen);
    return { service, key: '', model: chosen === null || gone ? MODELS[service] : chosen };
};

/** Have a program of the person's do the asking. */
export function askProgram(service: OwnProgram, model?: string): void {
    localStorage.setItem(ASSISTANT, service);
    if (model !== undefined) localStorage.setItem(`${ASSISTANT}.${service}`, model);
    signIn(programAccount(service));
}

/** Signed out at once. What comes later is only whether the service could be told too. */
export async function signOut(): Promise<void> {
    const { account } = useAccount.getState();
    useAccount.setState({ account: null });
    if (isAssistant(account?.service ?? null)) localStorage.removeItem(ASSISTANT);
    if (account?.service === 'chatgpt') await desktop('chatgpt_sign_out');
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
    if (!Credential || !account.key || account.service === 'own') return;
    await navigator.credentials.store(new Credential({ id: SERVICE_NAMES[account.service], name: 'Openjammer', password: account.key })).catch(() => {});
}

/** The account from last time: the program they chose, the ChatGPT plan the desktop app knows, or what the browser keeps for this page, if the person let it hand it over without asking. */
export async function remembered(): Promise<Account | null> {
    const program = localStorage.getItem(ASSISTANT);
    if (isTauri() && isAssistant(program)) return programAccount(program);
    if (await chatGptToken().catch(() => null)) return { service: 'chatgpt', key: '', model: localStorage.getItem(CHATGPT_MODEL) ?? MODELS.chatgpt };
    if (!passwordCredential()) return null;
    const found = (await navigator.credentials.get({ password: true, mediation: 'silent' } as CredentialRequestOptions).catch(() => null)) as PasswordCredentialLike | null;
    return found?.password ? accountFrom(found.password) : null;
}

// ---- a ChatGPT plan, in the desktop app ----------------------------------------------

/** Where a person sees and sets what of their plan an app may use. */
export const CHATGPT_USAGE = 'https://chatgpt.com/settings/usage';
/** The model the plan was found to have, so the next launch need not ask. */
const CHATGPT_MODEL = 'openjammer.chatgpt.model';

const desktop = async (command: string): Promise<unknown> => getInvoke()?.(command);

/** The token for the next request, renewed when it is nearly over. None when nobody is signed in. */
export async function chatGptToken(): Promise<string | null> {
    return ((await desktop('chatgpt_token')) as string | null | undefined) ?? null;
}

/** The usual model, or the first one the plan has. */
async function chatGptModel(token: string): Promise<string> {
    const answer = await fetch('https://api.openai.com/v1/models', { headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
    const { models = [] } = ((await answer?.json().catch(() => null)) ?? {}) as { models?: Array<{ slug: string; visibility?: string }> };
    const offered = models.filter(({ visibility }) => visibility === 'list').map(({ slug }) => slug);
    return offered.includes(MODELS.chatgpt) ? MODELS.chatgpt : (offered[0] ?? MODELS.chatgpt);
}

/**
 * Sign in with ChatGPT in the person's own browser, which comes back to the
 * app by itself. `first` when this account was never used here before.
 */
export async function signInWithChatGpt(signal: AbortSignal): Promise<{ account: Account; first: boolean }> {
    signal.addEventListener('abort', () => void desktop('chatgpt_stop'), { once: true });
    const first = (await desktop('chatgpt_sign_in')) === true;
    signal.throwIfAborted();
    const token = await chatGptToken();
    if (!token) throw new Error('ChatGPT did not finish the sign-in.');
    const model = await chatGptModel(token);
    localStorage.setItem(CHATGPT_MODEL, model);
    return { account: { service: 'chatgpt', key: '', model }, first };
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
