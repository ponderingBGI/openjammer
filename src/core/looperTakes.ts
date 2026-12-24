/**
 * What happens in the loopers of the patch, followed whether or not their cards
 * are in sight: what each layer looks like ({@link LoopMemory}), and a step in
 * the history for each layer that comes or goes. A pedal, a cable and the card
 * all play a looper, so the step is made from what the engine says there is and
 * not from who asked: Ctrl+Z takes the last layer away again, and brings back
 * one that was taken away.
 *
 * The sound itself stays in the engine. A layer taken away keeps its sound until
 * its place is needed; a step for a layer that is gone for good does nothing.
 */

import { registerHistoryDriver, useHistoryStore, type HistoryEntry, type LooperVerb } from '../store/historyStore';
import type { CoreSession } from './CoreSession';
import type { CoreValueHub } from './coreValues';
import { loopersIn } from './coreLoopers';
import { soundReaches } from './coreMixer';
import { useCoreRuntime } from './coreRuntime';
import { layersIn, LoopMemory, LOOPING, type LooperNow } from './loopMemory';

/** How long an undo asked for may take to be seen, in milliseconds: after that a change is somebody's own. */
const ANSWERED = 2000;

/** Quiet is seen too: the ear hears level by its ratio. */
export const loudOf = (level: number): number => Math.min(1, Math.max(0, level || 0) ** 0.45);

const PORTS = ['state', 'kept', 'position', 'loop', 'level'] as const;

/** One looper. */
class Followed {
    readonly memory = new LoopMemory();
    readonly listeners = new Set<() => void>();
    /** Which layers there were, once the engine has said so on this connection. */
    kept: number | null = null;
    said = false;
    /** Which take each layer is: a place that was recorded over holds another. */
    readonly takes = new Map<number, number>();
    /** The newest step of the history when what is being recorded began. */
    began: HistoryEntry | undefined;
    state: number = LOOPING.empty;
    /** The layers an undo or redo has asked for, and until when. */
    asked = { layers: 0, until: 0 };
    off: () => void = () => {};
}

let takes = 0;
const followed = new WeakMap<CoreValueHub, Map<string, Followed>>();

/** What is seen of a looper, or nothing yet. */
export function looperSeen(hub: CoreValueHub | null, node: string): { memory: LoopMemory; subscribe: (listener: () => void) => () => void } | null {
    const one = hub && followed.get(hub)?.get(node);
    return one ? {
        memory: one.memory,
        subscribe: (listener) => {
            one.listeners.add(listener);
            return () => one.listeners.delete(listener);
        },
    } : null;
}

/** What the engine last said of a looper. */
export function looperNow(hub: Pick<CoreValueHub, 'get'>, node: string): LooperNow {
    const [state, kept, position, seconds] = PORTS.map((port) => Number(hub.get(`${node}.${port}`) ?? 0));
    return { state: Math.round(state!), kept: Math.round(kept!), position: position!, seconds: seconds! };
}

const newest = (): HistoryEntry | undefined => {
    const { entries, cursor } = useHistoryStore.getState();
    return entries[cursor - 1];
};

const records = (state: number) => state === LOOPING.waiting || state === LOOPING.firstTake || state === LOOPING.layer;

/** The node of the served patch that has `path` in it: itself, or the group it is in. */
const outermost = (path: string) => path.split('/')[0]!;

/**
 * Whether what `node` sounds like now goes into a loop: a looper records, and
 * hears it. The loop plays it from then on.
 */
export function goesIntoLoop({ patch, kinds }: Pick<CoreSession, 'patch' | 'kinds'>, node: string): boolean {
    const { hub } = useCoreRuntime.getState();
    const loopers = (hub && followed.get(hub)) ?? new Map<string, Followed>();
    const recording = new Set([...loopers].filter(([, { state }]) => records(state)).map(([path]) => outermost(path)));
    return recording.size > 0 && soundReaches(patch, outermost(node), recording, kinds);
}

/** Follow the loopers of a session. `stopTake` calls off what is being recorded, if that is the newest thing done. */
export function attachLooperTakes(session: CoreSession, hub: CoreValueHub): { detach: () => void; stopTake: () => boolean } {
    const all = new Map<string, Followed>();
    followed.set(hub, all);

    const look = (node: string, one: Followed) => {
        if (!one.said) return;
        const now = looperNow(hub, node);
        one.memory.see(now, loudOf(Number(hub.get(`${node}.level`) ?? 0)));
        if (now.state !== one.state) one.began = newest();
        one.state = now.state;
        if (one.kept !== null && now.kept !== one.kept) changed(node, one, now.kept);
        one.kept = now.kept;
        for (const listener of one.listeners) listener();
    };

    const changed = (node: string, one: Followed, kept: number) => {
        const came = layersIn(kept & ~one.kept!);
        const went = layersIn(one.kept! & ~kept);
        const mine = performance.now() < one.asked.until ? one.asked.layers : 0;
        one.asked.layers &= ~(kept ^ one.kept!);
        const own = (n: number) => (mine & (1 << (n - 1))) !== 0;
        const named = (layers: number[]) => layers.filter((n) => !own(n)).map((n) => ({ layer: n, take: one.takes.get(n)! }));
        for (const n of came) if (!own(n) || !one.takes.has(n)) one.takes.set(n, ++takes);
        for (const n of went) if (!one.takes.has(n)) one.takes.set(n, ++takes);
        const [back, drop] = [named(came), named(went)];
        if (!back.length && !drop.length) return;
        useHistoryStore.getState().record(
            [{ domain: 'looper', verb: { node, back, drop } }],
            [{ domain: 'looper', verb: { node, back: drop, drop: back } }],
            back.length ? 'Record a layer' : drop.length > 1 ? 'Clear the loop' : 'Take a layer away',
            'graph',
        );
        // The step is of the take before this one.
        one.began = newest();
    };

    const apply = ({ node, back, drop }: LooperVerb) => {
        const one = all.get(node);
        if (!one) return;
        for (const [port, layers] of [['back', back], ['drop', drop]] as const) for (const { layer, take } of layers) {
            // Another take has its place now.
            if (one.takes.get(layer) !== take) continue;
            one.asked = { layers: one.asked.layers | (1 << (layer - 1)), until: performance.now() + ANSWERED };
            void session.fire(`${node}.${port}`, layer);
        }
    };

    const unfollow = (node: string) => {
        all.get(node)?.off();
        all.delete(node);
    };
    const follow = () => {
        const there = new Set(loopersIn(session));
        for (const node of [...all.keys()]) if (!there.has(node)) unfollow(node);
        for (const node of there) {
            if (all.has(node)) continue;
            const one = new Followed();
            all.set(node, one);
            const offs = PORTS.map((port) => hub.subscribe(`${node}.${port}`, () => {
                if (port === 'kept') one.said = true;
                look(node, one);
            }));
            one.off = () => { for (const off of offs) off(); };
        }
    };
    let asked = false;
    const followSoon = () => {
        if (asked) return;
        asked = true;
        queueMicrotask(() => {
            asked = false;
            if (followed.get(hub) === all) follow();
        });
    };
    const offs = [
        session.on('loaded', followSoon),
        session.on('op', (op) => { if (op.op === 'node' || op.op === 'del' || op.op === 'kind') followSoon(); }),
        session.on('inside', followSoon),
        // What was there when the connection went is no news when it is back.
        session.on('status', (status) => { if (status !== 'live') for (const one of all.values()) [one.kept, one.said] = [null, false]; }),
        registerHistoryDriver((verbs) => { for (const item of verbs) if (item.domain === 'looper') apply(item.verb); }),
    ];
    follow();

    return {
        detach: () => {
            for (const off of offs) off();
            for (const node of [...all.keys()]) unfollow(node);
            followed.delete(hub);
        },
        stopTake: () => {
            let stopped = false;
            for (const [node, one] of all) {
                if (!records(one.state) || one.began !== newest()) continue;
                void session.fire(`${node}.undo`);
                stopped = true;
            }
            return stopped;
        },
    };
}
