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
 *
 * Each layer is kept as a file too, which the looper's `layer<n>` input names:
 * so a loop is there again when the project is opened, and a layer can be
 * carried to anything that plays a sound. The input follows the layer without a
 * step of its own. A layer that follows the input instead (a file let go on the
 * looper, the project opened, an undo of either) makes no step here: the edit is
 * the step.
 *
 * An engine that has just started holds nothing yet: the loops of one that
 * crashed are still being read, and nobody took them away. So the looper itself
 * says of which layers the file is no longer what is there (`old`), also when
 * that came about while nobody here was listening, and only then is an input let
 * go of, or another file asked for.
 */

import { useInk } from '../song/ink';
import { tempoNow } from '../store/arrangementStore';
import { registerHistoryDriver, useHistoryStore, type HistoryEntry, type LooperVerb } from '../store/historyStore';
import { keptBytes } from './audition';
import type { CoreGraphBinding } from './coreGraph';
import { isGroupKind, splitStoreId } from './coreGroups';
import { parseBlobRef } from './coreLive';
import { looperSets, loopersIn, nodesOf, unreadInsides } from './coreLoopers';
import { readWav } from './coreSamples';
import type { CoreSession } from './CoreSession';
import type { CoreValueHub } from './coreValues';
import { soundReaches } from './coreMixer';
import { useCoreRuntime } from './coreRuntime';
import { LOOPER_LAYERS, looperLayer } from './kindPorts';
import { alongLoop, layersIn, LoopMemory, LOOPING, type LooperNow } from './loopMemory';

/** How long an undo asked for may take to be seen, in milliseconds: after that a change is somebody's own. */
const ANSWERED = 2000;

/** So long after a looper begins to record the page may hear of it, in milliseconds. */
const HEARD_LATE_MS = 250;

/** Quiet is seen too: the ear hears level by its ratio. */
export const loudOf = (level: number): number => Math.min(1, Math.max(0, level || 0) ** 0.45);

const PORTS = ['state', 'kept', 'old', 'position', 'loop', 'level'] as const;

/** One looper. */
class Followed {
    readonly memory = new LoopMemory();
    readonly listeners = new Set<() => void>();
    /** Which layers there were, once the engine has said so on this connection. */
    kept: number | null = null;
    /** The outputs the engine has said on this connection: what stands there of the others is of the one before. */
    readonly said = new Set<string>();
    /** The layers whose file is no longer what is there, as the engine says: a bit for each. */
    old = 0;
    /** The layers whose file has changed since: what `old` says of them is of the one before. */
    newly = 0;
    /** Whether the engine on this connection has had the loop run, or wait to. */
    ran = false;
    /** Which take each layer is: a place that was recorded over holds another. */
    readonly takes = new Map<number, number>();
    /** The newest step of the history when what is being recorded began. */
    began: HistoryEntry | undefined;
    state: number = LOOPING.empty;
    /** The layers an undo or redo has asked for, and until when. */
    asked = { layers: 0, until: 0 };
    /** The files its `layer` inputs name, by the layer. */
    files = new Map<number, string>();
    /** The layers whose input is being set from here, and how many times: what the patch says of them until then is no news. */
    readonly naming = new Map<number, number>();
    /** The layers that come or go because their input changed: a bit for each. */
    byFile = 0;
    /** The layers whose file was asked for, until it is named. */
    readonly keeping = new Set<number>();
    /** The layers whose file was read for its shape. */
    readonly read = new Map<number, string>();
    /** Set while a file is let go on it with nothing in it: it plays once the file is there. */
    plays = false;
    /** Whether its inputs are its own, not those of every use of a group. */
    alone = true;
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
    const said = (port: (typeof PORTS)[number]) => Number(hub.get(`${node}.${port}`) ?? 0);
    return { state: Math.round(said('state')), kept: Math.round(said('kept')), position: said('position'), seconds: said('loop') };
}

const newest = (): HistoryEntry | undefined => {
    const { entries, cursor } = useHistoryStore.getState();
    return entries[cursor - 1];
};

/** The layers that have a file: a bit for each. */
const named = (one: Followed) => [...one.files.keys()].reduce((bits, n) => bits | (1 << (n - 1)), 0);

/** Whether a take goes on, or waits for the beat to begin. */
export const records = (state: number) => state === LOOPING.waiting || state === LOOPING.firstTake || state === LOOPING.layer;

/** Play a looper as soon as it has something to play: a file is on its way into it. */
export function playWhenLoaded(hub: CoreValueHub | null, node: string): void {
    const one = hub && followed.get(hub)?.get(node);
    if (one && one.state === LOOPING.empty) one.plays = true;
}

/** The files of a looper's layers. */
export function layerFiles(hub: CoreValueHub | null, node: string): string[] {
    return [...((hub && followed.get(hub)?.get(node))?.files.values() ?? [])];
}

/**
 * Where a file let go on a looper goes: a place that has no layer, one never
 * used first, since undo may bring back what was in another. None when all are taken.
 */
export function freeLayer(hub: CoreValueHub | null, node: string): number | null {
    const one = hub && followed.get(hub)?.get(node);
    if (!one) return null;
    const free = Array.from({ length: LOOPER_LAYERS }, (_, i) => i + 1).filter((n) => !((one.kept ?? 0) & (1 << (n - 1))) && !one.files.has(n));
    return free.find((n) => !one.takes.has(n)) ?? free[0] ?? null;
}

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

/**
 * A looper has begun to record. What was struck just before the page heard of it
 * (a hand plays on the beat it presses the pedal on) is in the loop as well: it
 * is one phrase with what follows, and does not go into the song beside it.
 */
function takesAlong(session: Pick<CoreSession, 'patch' | 'kinds'>): void {
    const { phrases, turned } = useInk.getState();
    const since = performance.now() - HEARD_LATE_MS;
    for (const { id, on, startedAt, looped, kept, keeping } of phrases) {
        if (startedAt >= since && !looped && !kept && !keeping && goesIntoLoop(session, on)) turned(id, { looped: true });
    }
}

/** Follow the loopers of a session. `edit` changes the patch with no step in the history. `stopTake` calls off what is being recorded, if that is the newest thing done. */
export function attachLooperTakes(session: CoreSession, hub: CoreValueHub, edit: CoreGraphBinding['applyEdit']): { detach: () => void; stopTake: () => boolean } {
    const all = new Map<string, Followed>();
    followed.set(hub, all);

    const look = (node: string, one: Followed) => {
        if (!one.said.has('kept') || !one.said.has('state')) return;
        const now = looperNow(hub, node);
        const old = one.said.has('old') ? Math.round(Number(hub.get(`${node}.old`) ?? 0)) : 0;
        one.newly &= old;
        one.old = old & ~one.newly;
        one.ran ||= records(now.state) || now.state === LOOPING.playing || now.state === LOOPING.held;
        one.memory.see(now, loudOf(Number(hub.get(`${node}.level`) ?? 0)));
        const begins = records(now.state) && !records(one.state);
        if (now.state !== one.state) one.began = newest();
        one.state = now.state;
        if (begins) takesAlong(session);
        // What a first take is recorded over is gone, files and all.
        if (now.state === LOOPING.firstTake) {
            one.byFile = 0;
            if (one.alone) for (const n of [...one.files.keys()]) name(node, one, n, null);
        }
        if (one.kept === null) one.byFile &= ~now.kept;
        else if (now.kept !== one.kept) changed(node, one, now.kept);
        one.kept = now.kept;
        if (one.plays && now.kept) {
            one.plays = false;
            if (now.state === LOOPING.stopped) void session.fire(`${node}.play`);
        }
        follows(node, one);
        waits(node, one);
        for (const listener of one.listeners) listener();
    };

    /**
     * Whether the loop begins with the transport when the project is opened:
     * one that played last does, one that was stopped does not.
     */
    const waits = (node: string, one: Followed) => {
        // Its files are still on their way.
        if (!one.alone || (!one.kept && one.files.size)) return;
        const plays = one.state === LOOPING.playing || one.state === LOOPING.layer;
        if (!plays && ((one.state !== LOOPING.stopped && one.state !== LOOPING.empty) || !one.ran)) return;
        const { holder, local } = splitStoreId(node);
        const build = () => {
            const waits = plays && nodesOf(session, (kind) => kind === 'ctl.transport').length > 0;
            if ((looperSets(session, node)?.get('waits') === '1') === waits) return null;
            return [waits ? `set ${local}.waits 1` : `unset ${local}.waits`];
        };
        if (build()) void edit(build, 'Keep a loop with the song', { holder, aside: true, quiet: true });
    };

    /** Name the file of each layer that has none, and no file where there is no layer. */
    const follows = (node: string, one: Followed) => {
        if (one.kept === null) return;
        const { seconds } = looperNow(hub, node);
        for (let n = 1; n <= LOOPER_LAYERS; n++) {
            const bit = 1 << (n - 1);
            const file = one.files.get(n);
            if (one.kept & bit) {
                if (file && !(one.old & bit)) void draw(one, n, file, seconds);
                else if (one.alone && (file || !(one.byFile & bit)) && !one.keeping.has(n)) {
                    one.keeping.add(n);
                    void session.request(`take ${node} ${n}`);
                }
            } else {
                one.keeping.delete(n);
                one.read.delete(n);
                if (file && one.alone && one.old & bit) name(node, one, n, null);
            }
        }
    };

    /** Set the input of a layer to its file, or to none. */
    const name = (node: string, one: Followed, n: number, constant: string | null) => {
        if (constant) one.files.set(n, constant);
        else one.files.delete(n);
        one.newly |= 1 << (n - 1);
        one.naming.set(n, (one.naming.get(n) ?? 0) + 1);
        const { holder, local } = splitStoreId(node);
        const ref = `${local}.${looperLayer(n)}`;
        const build = () => (looperSets(session, node)?.get(looperLayer(n)) === (constant ?? undefined) ? null : [constant ? `set ${ref} ${constant}` : `unset ${ref}`]);
        void edit(build, 'Keep a layer', { holder, aside: true, quiet: true }).finally(() => {
            const left = one.naming.get(n)! - 1;
            if (left) return void one.naming.set(n, left);
            one.naming.delete(n);
            if (all.get(node) === one) readFiles(node, one);
        });
    };

    /** Draw a layer nobody saw being recorded, from its file. */
    const draw = async (one: Followed, n: number, constant: string, seconds: number) => {
        const hash = parseBlobRef(constant)?.hash;
        if (!hash || !(seconds > 0) || one.memory.layers.get(n) || one.read.get(n) === hash) return;
        one.read.set(n, hash);
        const bytes = await keptBytes(session, hash);
        const wav = bytes && readWav(bytes);
        if (!wav || typeof wav === 'string' || one.read.get(n) !== hash || one.memory.layers.get(n)) return;
        one.memory.draw(n, alongLoop(wav, seconds, loudOf, tempoNow()));
        for (const listener of one.listeners) listener();
    };

    /** See which files the inputs name now: what changed by an edit brings its layer, or takes it away. */
    const readFiles = (node: string, one: Followed) => {
        const sets = looperSets(session, node);
        // It is in a group that is read again after the connection was gone.
        if (!sets) return;
        for (let n = 1; n <= LOOPER_LAYERS; n++) {
            const now = sets.get(looperLayer(n));
            if (now === one.files.get(n) || one.naming.has(n)) continue;
            one.newly |= 1 << (n - 1);
            if (now) one.files.set(n, now);
            else one.files.delete(n);
            if (now || (one.kept ?? 0) & (1 << (n - 1))) one.byFile |= 1 << (n - 1);
            if (now) one.memory.layers.delete(n);
        }
    };

    const changed = (node: string, one: Followed, kept: number) => {
        const came = layersIn(kept & ~one.kept!);
        const went = layersIn(one.kept! & ~kept);
        const mine = performance.now() < one.asked.until ? one.asked.layers : 0;
        one.asked.layers &= ~(kept ^ one.kept!);
        const own = (n: number) => ((mine | (one.byFile & ~one.old)) & (1 << (n - 1))) !== 0;
        const steps = (layers: number[]) => layers.filter((n) => !own(n)).map((n) => ({ layer: n, take: one.takes.get(n)! }));
        for (const n of came) if (!own(n) || !one.takes.has(n)) one.takes.set(n, ++takes);
        for (const n of went) if (!one.takes.has(n)) one.takes.set(n, ++takes);
        const [back, drop] = [steps(came), steps(went)];
        // What went for another file is still to come.
        for (const n of [...came, ...went.filter((n) => !one.files.has(n))]) one.byFile &= ~(1 << (n - 1));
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
        // A group not read yet may hold more loopers, and more uses of one.
        const whole = !unreadInsides(session).some((kind) => isGroupKind(session.kinds.get(kind)));
        if (whole) for (const node of [...all.keys()]) if (!there.has(node)) unfollow(node);
        const uses = new Map<unknown, number>();
        for (const node of there) {
            const sets = looperSets(session, node);
            uses.set(sets, (uses.get(sets) ?? 0) + 1);
        }
        for (const node of there) {
            const alone = uses.get(looperSets(session, node)) === 1 && (whole || !node.includes('/'));
            const known = all.get(node);
            if (known) {
                const nowAlone = alone && !known.alone;
                known.alone = alone;
                readFiles(node, known);
                if (nowAlone) look(node, known);
                continue;
            }
            const one = new Followed();
            one.alone = alone;
            all.set(node, one);
            readFiles(node, one);
            const offs = PORTS.map((port) => hub.subscribe(`${node}.${port}`, () => {
                // Said before the connection went, and heard a frame later.
                if (session.status !== 'live') return;
                one.said.add(port);
                look(node, one);
            }));
            one.off = () => { for (const off of offs) off(); };
        }
    };
    const readAll = () => { for (const [node, one] of all) readFiles(node, one); };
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
        session.on('op', (op) => {
            if (op.op === 'node' || op.op === 'del' || op.op === 'kind') followSoon();
            else if (op.op === 'set' || op.op === 'unset') readAll();
        }),
        session.on('inside', () => { readAll(); followSoon(); }),
        session.on('insideRead', followSoon),
        session.on('taken', (node, n, constant) => {
            const one = all.get(node);
            if (!one?.alone || !((one.kept ?? 0) & (1 << (n - 1))) || one.byFile & ~one.old & (1 << (n - 1))) return;
            one.keeping.delete(n);
            one.read.set(n, parseBlobRef(constant)?.hash ?? '');
            if (one.files.get(n) !== constant) name(node, one, n, constant);
        }),
        // What was there when the connection went is no news when it is back, and its files are read again.
        session.on('status', (status) => { if (status !== 'live') for (const one of all.values()) {
            [one.kept, one.old, one.newly, one.ran, one.byFile] = [null, 0, 0, false, named(one)];
            one.asked = { layers: 0, until: 0 };
            one.said.clear();
            one.keeping.clear();
        } }),
        // One that failed may begin with nothing, and reads its files again: no one took its layers away.
        session.on('failed', (reason) => {
            const one = all.get(/^node '([^']+)' is started again/.exec(reason)?.[1] ?? '');
            if (one) one.byFile |= named(one);
        }),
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
