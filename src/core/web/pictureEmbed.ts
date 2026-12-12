/** One text-only brief, in an ephemeral browser patch. No worker or engine door. */
import { pictureEmbed } from '../pictureEmbedMode';
import type { CoreGraphBinding } from '../coreGraph';
import { quoteText, unquoteText } from '../protocol';

export const BRIEF_KIND = 'picture.brief';
export const SHAPES = ['4:5', '9:16', '1:1', '3:2'] as const;
export const PROVIDERS = ['picture.codex', 'picture.banana'] as const;
export const PROMPT_LIMIT = 4000;
const PARENTS = new Set(['https://lycatra.com', 'https://dev.lycatra.com']);
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const origins = new WeakMap<CoreGraphBinding, string>();

/** A referrer can name an origin for the handshake, never grant trust. */
export function parentOrigin(page: Location, referrer: string, dev = import.meta.env.DEV): string | null {
    if (!pictureEmbed(page.search) || page.hash) return null;
    const query = new URLSearchParams(page.search);
    if ([...query.keys()].some((key) => query.getAll(key).length !== 1 || !['core', 'view', 'chrome', 'embed', 'parentOrigin'].includes(key))) return null;
    try {
        const origin = query.get('parentOrigin') ?? new URL(referrer).origin;
        if (PARENTS.has(origin)) return origin;
        const url = new URL(origin);
        if (dev && LOOPBACK.has(page.hostname) && LOOPBACK.has(url.hostname) && url.protocol === 'http:' && url.origin === origin) return origin;
    } catch { /* No usable referrer. */ }
    return null;
}

interface Draft {
    prompt: string;
    shape: typeof SHAPES[number];
    provider: typeof PROVIDERS[number];
}

function fields(value: Record<string, unknown>): Draft | null {
    const prompt = value.prompt;
    const provider = PROVIDERS.find((name) => value.provider === name);
    const shape = SHAPES.find((name) => value.shape === name);
    if (!provider || !shape || typeof prompt !== 'string' || prompt.length > PROMPT_LIMIT) return null;
    for (const c of prompt) if (c < ' ' && c !== '\n' && c !== '\t') return null;
    return { prompt, shape, provider };
}

/** Install only after connecting to the disposable engine in this page. Consume one valid request. */
export function receiveBrief(binding: CoreGraphBinding, frame: Window = window): void {
    if (frame.parent === frame) return;
    const origin = parentOrigin(frame.location, frame.document.referrer);
    if (!origin) return;
    const open = (e: MessageEvent) => {
        if (e.source !== frame.parent || e.origin !== origin || !e.data || e.data.type !== 'lycatra.picture.open' || e.data.version !== 1) return;
        if (Object.keys(e.data).length !== 5) return;
        const draft = fields(e.data);
        if (!draft) return;
        frame.removeEventListener('message', open);
        const { patch, layout } = binding.model();
        if (patch.nodes.size || patch.wires.size || layout.nodes.size) return;
        // No payload is interpreted as an op or a kind name. Only constants in a fixed node.
        const inputs = new Map(Object.entries(draft).map(([port, text]) => [port, quoteText(text)]));
        origins.set(binding, origin);
        const x = Math.max(12, Math.round((frame.innerWidth - 440) / 2));
        const y = Math.max(8, Math.round((frame.innerHeight - 480) / 2));
        void binding.addKind(BRIEF_KIND, { x, y }, undefined, inputs);
    };
    frame.addEventListener('message', open);
    frame.parent.postMessage({ type: 'openjammer.picture.ready', version: 1 }, origin);
}

/** Only a binding initialized from an allowed parent can offer the return action. */
export function canReturnBrief(binding: CoreGraphBinding): boolean {
    return origins.has(binding);
}

/** Called by the button only. Never serialize the project, connected inputs, or other nodes. */
export async function returnBrief(binding: CoreGraphBinding, id: string, frame: Window = window): Promise<boolean> {
    const origin = origins.get(binding);
    if (!origin) return false;
    await binding.idle();
    const { patch } = binding.model();
    const node = patch.nodes.get(id);
    if (patch.nodes.size !== 1 || patch.wires.size || node?.kind !== BRIEF_KIND) return false;
    const draft = fields({
        prompt: unquoteText(node.sets.get('prompt') ?? ''),
        shape: unquoteText(node.sets.get('shape') ?? SHAPES[0]),
        provider: unquoteText(node.sets.get('provider') ?? PROVIDERS[0]),
    });
    if (!draft) return false;
    frame.parent.postMessage({ type: 'openjammer.picture.draft', version: 1, ...draft }, origin);
    return true;
}
