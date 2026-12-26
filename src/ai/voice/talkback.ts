/**
 * The microphone of the patch, for the assistant: while the button of an
 * `audio.talkback` is held, what it lets through on `said` is what the person
 * asks. The engine has the microphone, so it works on a stage, where a page
 * could not open it, and it goes where the wires say. How it went comes back
 * into the node as a sound for whoever has no screen.
 */

import type { CoreGraphBinding } from '../../core/coreGraph';
import type { CoreSession } from '../../core/CoreSession';
import type { CoreValueHub } from '../../core/coreValues';
import { useGraphStore } from '../../store/graphStore';
import { useAskStore } from '../../store/askStore';
import { atRate, liveEar, RATE, type LiveEar } from './ear';
import { loudest } from './microphone';

export const TALKBACK = 'audio.talkback';

/** How often what is said is fetched: the engine keeps two seconds. */
const EVERY_MS = 60;
/** How often its place is looked up while nobody talks. */
const REST_MS = 900;
/** Shorter than any word. */
const LEAST_S = 0.3;
/** Below this nobody spoke. */
const QUIET = 0.004;

/** Something said, for the ask it becomes. */
export interface Take {
    /** Mono, at 16 kHz. */
    sound: Float32Array<ArrayBuffer>;
    /** The words, where somebody heard them live. */
    words?: Promise<string | null>;
}

type Engine = Pick<CoreSession, 'tap' | 'on' | 'fire' | 'values'>;

/** One such node: hears it until it is stopped. */
export function followOne(node: string, engine: Engine, onTake: (take: Take) => number | null, ears: () => LiveEar | null = liveEar): () => void {
    const said = `${node}.said`;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** The frame after the last one that was fetched. */
    let next: number | undefined;
    let over = false;
    let talking = false;
    let busy = false;
    let pieces: Float32Array[] | null = null;
    let rate = 0;
    let ear: LiveEar | null = null;

    const signal = (what: 'heard' | 'done' | 'failed') => void engine.fire(`${node}.${what}`);

    /** Fetch what came since. Whoever is not talking gives silence, and that is let go. */
    async function fetch(): Promise<void> {
        const piece = await engine.tap(said, next).catch(() => null);
        if (!piece) return;
        next = piece.frame + piece.samples.length / Math.max(1, piece.channels);
        if (!pieces) return;
        let sound = piece.channels > 1 ? piece.samples.filter((_, i) => i % piece.channels === 0) : piece.samples;
        if (!pieces.length) {
            const first = sound.findIndex((x) => x !== 0);
            if (first < 0) return;
            sound = sound.subarray(first);
        }
        rate = piece.rate;
        pieces.push(sound);
        ear?.hear(sound, rate);
    }

    function finish(): void {
        const all = pieces ?? [];
        const listened = ear;
        pieces = null;
        ear = null;
        const whole = new Float32Array(all.reduce((sum, { length }) => sum + length, 0));
        all.reduce((at, piece) => (whole.set(piece, at), at + piece.length), 0);
        const words = listened && all.length ? listened.stop() : undefined;
        const sound = atRate(whole, rate || RATE, RATE);
        if (sound.length < LEAST_S * RATE || loudest(sound) < QUIET) return signal('failed');
        const id = onTake({ sound, words });
        if (id !== null) follow(id, signal);
    }

    async function step(): Promise<void> {
        if (busy || over) return;
        busy = true;
        clearTimeout(timer);
        // Read before it is fetched: what was said until then is all there after.
        const on = talking;
        if (on && !pieces) {
            pieces = [];
            ear = ears();
        }
        await fetch();
        if (!on && pieces) finish();
        busy = false;
        if (!over) timer = setTimeout(() => void step(), talking || pieces ? EVERY_MS : REST_MS);
    }

    const hear = (text: string | undefined) => {
        const now = Number(text ?? 0) > 0;
        if (now === talking) return;
        talking = now;
        void step();
    };
    const off = engine.on('value', (ref, value) => {
        if (ref === `${node}.talking`) hear(String(value));
    });
    hear(engine.values.get(`${node}.talking`));
    void step();
    return () => {
        over = true;
        clearTimeout(timer);
        off();
    };
}

/** Say how an ask went, once each. */
function follow(id: number, signal: (what: 'heard' | 'done' | 'failed') => void): void {
    let heard = false;
    const look = () => {
        const ask = useAskStore.getState().asks.find((one) => one.id === id);
        if (ask?.phase === 'hearing') return;
        const failed = ask ? ask.phase === 'failed' : true;
        if (ask?.phase === 'working') {
            if (!heard) signal('heard');
            heard = true;
            return;
        }
        off();
        signal(failed ? 'failed' : 'done');
    };
    const off = useAskStore.subscribe(look);
    look();
}

/** Follow every talkback of the patch as they come and go. `onSome` is told when there is one: somebody is going to talk. */
export function followTalkbacks(binding: Pick<CoreGraphBinding, 'model'>, engine: Engine, hub: Pick<CoreValueHub, 'subscribe'>, onTake: (take: Take) => number | null, onSome: () => void): () => void {
    const followed = new Map<string, () => void>();
    let some = false;
    const look = () => {
        const { nodes } = binding.model().patch;
        const here = [...nodes].flatMap(([id, { kind }]) => (kind === TALKBACK ? [id] : []));
        for (const [id, stop] of followed) {
            if (here.includes(id)) continue;
            stop();
            followed.delete(id);
        }
        for (const id of here) {
            if (followed.has(id)) continue;
            // The hub keeps it watched; what it says is read as it comes, not frame by frame, for there may be no screen.
            const unwatch = hub.subscribe(`${id}.talking`, () => {});
            const stop = followOne(id, engine, onTake);
            followed.set(id, () => {
                stop();
                unwatch();
            });
        }
        if (here.length && !some) onSome();
        some = here.length > 0;
    };
    // What is on the canvas changed: the patch is read, for it may be in a group.
    const off = useGraphStore.subscribe((now, before) => {
        if (now.nodes !== before.nodes) look();
    });
    look();
    return () => {
        off();
        followed.forEach((stop) => stop());
    };
}
