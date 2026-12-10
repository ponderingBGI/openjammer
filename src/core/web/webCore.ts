/**
 * Start the engine in this page (`?core=web`, plan step A13): fetch and check
 * its files (`webAssets.ts`), start the page's audio with the engine on its
 * audio thread (`ojWebProcessor.ts`), and hand `CoreSession` a socket factory
 * whose sockets are channels to that engine. The rest of the interface is
 * the same as for an engine on the computer.
 */

import processorUrl from './ojWebProcessor.ts?worker&url';
import { loadBundle, type WebBundle } from './webAssets';
import { portSocketFactory } from './portSocket';
import type { SocketFactory } from '../CoreSession';

/** The patch a page starts with until it keeps one of its own. */
export const FIRST_EXAMPLE = 'wobble';

/** The engine running in this page. */
export interface WebCore {
    /** For `CoreSession`: each socket is a new channel to the engine. */
    socket: SocketFactory;
    /** The word its door wants, made up here. */
    word: string;
    /** What could not be loaded but did not stop the engine (a kind's module, say). */
    problems: string[];
    /** The example patch it plays. */
    example: string;
    /** Whether the page's audio runs (a browser waits for a touch on the page). */
    running(): boolean;
    close(): void;
}

function makeWord(): string {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The folder of the engine's files on this page's origin. */
function folder(): string {
    const base = new URL(import.meta.env.BASE_URL ?? '/', window.location.href);
    if (base.origin !== window.location.origin) throw new Error('the engine’s files must come from this page’s own origin');
    return new URL('core-web/', base).href;
}

export async function startWebCore(example = FIRST_EXAMPLE): Promise<WebCore> {
    const bundle: WebBundle = await loadBundle(folder(), example);
    const context = new AudioContext({ latencyHint: 'interactive' });
    await context.audioWorklet.addModule(processorUrl);
    const node = new AudioWorkletNode(context, 'oj-web', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
    node.connect(context.destination);

    let endEngine: (why: string) => void = () => {};
    const ended = new Promise<string>((resolve) => (endEngine = resolve));
    const latencyMs = () => ((context.baseLatency ?? 0) + (context.outputLatency ?? 0)) * 1000;
    const word = makeWord();

    const booted = new Promise<string[]>((resolve, reject) => {
        node.port.onmessage = (event: MessageEvent<{ type: string; problems?: string[]; reasons?: string[] }>) => {
            const said = event.data;
            if (said.type === 'booted') resolve(said.problems ?? []);
            else if (said.type === 'failed') {
                const why = (said.reasons ?? []).join('; ') || 'the engine did not start';
                endEngine(why);
                reject(new Error(why));
            }
        };
    });
    const modules = bundle.kinds.flatMap((kind) => (kind.module ? [kind.module] : []));
    node.port.postMessage({ type: 'boot', engine: bundle.engine, kinds: bundle.kinds, patch: bundle.patch, word, latencyMs: latencyMs() }, [bundle.engine, ...modules]);

    const tell = () => node.port.postMessage({ type: 'sound', running: context.state === 'running', latencyMs: latencyMs() });
    context.onstatechange = tell;
    // A browser starts a page's audio only after a person touched the page.
    const start = () => {
        if (context.state === 'suspended') void context.resume().then(tell, tell);
    };
    const events = ['pointerdown', 'keydown'] as const;
    for (const name of events) window.addEventListener(name, start, { capture: true });
    start();
    tell();

    const problems = await booted;
    // For a browser test: the page's audio and the engine's node, to listen to what it plays.
    if (navigator.webdriver) (window as unknown as { __ojWebCore?: unknown }).__ojWebCore = { context, node };
    return {
        socket: portSocketFactory((port) => node.port.postMessage({ type: 'connect', port }, [port]), ended),
        word,
        problems,
        example: bundle.example,
        running: () => context.state === 'running',
        close() {
            for (const name of events) window.removeEventListener(name, start, { capture: true });
            endEngine('the engine in this page was closed');
            node.disconnect();
            void context.close();
        },
    };
}
