/**
 * The live state of a served patch that the interface shows: the sound card
 * (`audio`), the blobs the patch lacks (`missing`) and the keys others hold
 * down on each `keys.in`/`midi.in` node (`played`).
 *
 * `attachCoreLive` keeps it current from one session; the transport pill,
 * the status chip and the faces read it. It holds nothing of clips or of an
 * arrangement: notes come and go, nothing is recorded.
 */

import { create } from 'zustand';
import type { CoreAnswer, CoreSession } from './CoreSession';
import { parseAudioLine, parseInputLine, parseMissingLine, whereNamed, parseNote, routesOf, type CoreAudio, type CoreInput, type CoreNote, type CorePlugin, type CoreRoute, type MissingBlob } from './coreLive';
import { keysOfHolds, nextHolds } from './keysModes';

/** A take a recorder kept beside the patch, as `recorded` said it. */
export interface CoreTake {
    /** The constant that names it, `blob:<hash>:<name>.wav`: set an input to it to keep it in the patch. */
    constant: string;
    seconds: number;
}

/** The newest takes a recorder said, kept for the face. */
const TAKES_KEPT = 32;

interface CoreLiveState {
    /** The device, or `null` when the patch is served without one (`audio off`) or not yet asked. */
    audio: CoreAudio | null;
    /** True once `audio` was answered on this connection. */
    audioKnown: boolean;
    /** Blobs the patch names whose bytes are not here, by hash. */
    missing: ReadonlyMap<string, MissingBlob>;
    /** Keys others hold down, by node, each once: what `played` lines say. */
    heldByOthers: Readonly<Record<string, readonly number[]>>;
    /** The same with their rows (`keysModes.holdOf`): a key-up for one row leaves another's. */
    holdsByOthers: Readonly<Record<string, readonly number[]>>;
    /** Hashes whose bytes this page is sending, with the bytes sent so far. */
    sending: Readonly<Record<string, { sent: number; size: number }>>;
    /** The sound input `audio.in` nodes hear, or `null` when the engine was given none. */
    input: CoreInput | null;
    /** The takes each recorder kept this session, newest last. */
    takes: Readonly<Record<string, readonly CoreTake[]>>;
    /** How each node of a plugin kind runs, by node (`plugins`). */
    plugins: Readonly<Record<string, CorePlugin>>;
    /** The `audio.out` nodes routed to a device of their own, by node: what `audio` says of them. */
    routes: Readonly<Record<string, CoreRoute>>;
}

const EMPTY: CoreLiveState = { audio: null, audioKnown: false, missing: new Map(), heldByOthers: {}, holdsByOthers: {}, sending: {}, input: null, takes: {}, plugins: {}, routes: {} };

export const useCoreLive = create<CoreLiveState>(() => EMPTY);

/** How often the sound card's counts are read while the page shows them. */
export const AUDIO_POLL_MS = 2000;

/** Light the keys of a note that reached a node by another way than this page's own keys. */
export function showPlayed(node: string, note: CoreNote): void {
    if (note.what !== 'on' && note.what !== 'off' && note.what !== 'all') return;
    const { heldByOthers, holdsByOthers } = useCoreLive.getState();
    const holds = holdsByOthers[node] ?? [];
    const next = nextHolds(holds, note.what, note.key, note.row);
    if (next === holds) return;
    useCoreLive.setState({
        heldByOthers: { ...heldByOthers, [node]: keysOfHolds(next) },
        holdsByOthers: { ...holdsByOthers, [node]: next },
    });
}

type Same = (a: unknown, b: unknown) => boolean;

/** Whether two objects hold the same, as `same` has it. */
const alike = (same: Same): Same => (a, b) => {
    if (Object.is(a, b)) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    const [was, now] = [Object.entries(a), new Map(Object.entries(b))];
    return was.length === now.size && was.every(([key, value]) => now.has(key) && same(value, now.get(key)));
};

/** Things that say the same twice are one thing: who shows it is not drawn again for the answer to a question asked every few seconds. */
const kept = <T>(was: T, now: T): T => (alike(alike(Object.is))(was, now) ? was : now);

/**
 * Follow one session. Returns the function that stops following and clears
 * what was shown.
 */
export function attachCoreLive(session: CoreSession): () => void {
    let alive = true;
    const readAudio = async () => {
        if (session.status !== 'live') return;
        const answer = await session.request('audio');
        if (!alive || answer.gone) return;
        const line = answer.lines.find((l) => l.head === 'audio');
        const input = answer.lines.find((l) => l.head === 'input');
        useCoreLive.setState((was) => ({
            audio: kept(was.audio, atAskedLevel(line ? parseAudioLine(line.rest) : null)),
            input: kept(was.input, input ? parseInputLine(input.rest) : null),
            routes: kept(was.routes, routesOf(answer.lines)),
            audioKnown: true,
        }));
    };
    const hasPlugins = () => [...session.patch.nodes.values()].some((node) => session.kinds.get(node.kind)?.plugin);
    const readPlugins = async () => {
        if (session.status !== 'live') return;
        if (!hasPlugins()) {
            if (Object.keys(useCoreLive.getState().plugins).length) useCoreLive.setState({ plugins: {} });
            return;
        }
        const said = await session.plugins();
        if (!alive || !said) return;
        useCoreLive.setState({ plugins: Object.fromEntries(said.plugins.map((p) => [p.node, p])) });
    };
    const readMissing = async () => {
        if (session.status !== 'live') return;
        const missing = await session.missingBlobs();
        if (!alive || !missing) return;
        setMissing(missing);
    };
    const poll = setInterval(() => {
        void readAudio();
        void readPlugins();
    }, AUDIO_POLL_MS);

    const offs = [
        session.on('status', (status) => {
            if (status === 'live') {
                void readAudio();
                void readMissing();
                void readPlugins();
            } else if (status !== 'connecting') {
                // Keys others held are let go by the engine when they leave;
                // a lost connection hears none of it, so start clean.
                useCoreLive.setState({ heldByOthers: {}, holdsByOthers: {} });
            }
        }),
        session.on('loaded', () => {
            void readMissing();
            void readPlugins();
        }),
        session.on('op', (op) => {
            // An input set to a new blob, or a node that named one removed.
            if (useCoreLive.getState().missing.size > 0) void readMissing();
            if (op.op === 'node' || op.op === 'del' || op.op === 'kind') void readPlugins();
        }),
        session.on('song', () => {
            if (useCoreLive.getState().missing.size > 0) void readMissing();
        }),
        session.on('stopped', () => void readPlugins()),
        session.on('editor', (node, open) => {
            const plugins = useCoreLive.getState().plugins;
            const known = plugins[node];
            if (known) useCoreLive.setState({ plugins: { ...plugins, [node]: { ...known, editor: open } } });
        }),
        session.on('recorded', (node, constant, seconds) => {
            const takes = useCoreLive.getState().takes;
            // One that was cut short is said to each page that comes, so to this one again when it comes back.
            const others = (takes[node] ?? []).filter((take) => take.constant !== constant);
            useCoreLive.setState({ takes: { ...takes, [node]: [...others, { constant, seconds }].slice(-TAKES_KEPT) } });
        }),
        session.on('muted', (muted) => {
            const audio = useCoreLive.getState().audio;
            if (audio) useCoreLive.setState({ audio: { ...audio, muted } });
            void readAudio();
        }),
        session.on('underrun', () => void readAudio()),
        session.on('audioChanged', () => void readAudio()),
        session.on('missing', (rest) => {
            const missing = parseMissingLine(rest);
            if (missing) setMissing([...useCoreLive.getState().missing.values(), whereNamed(missing, session.patch, session.song)]);
        }),
        session.on('played', (node, words) => {
            const note = parseNote(words.split(/\s+/));
            if (note) showPlayed(node, note);
        }),
    ];
    if (session.status === 'live') {
        void readAudio();
        void readMissing();
    }
    return () => {
        alive = false;
        clearInterval(poll);
        for (const off of offs) off();
        useCoreLive.setState(EMPTY);
    };
}

/** What the engine lacks and this page is not bringing already: a file just dropped is on its way, not missing. */
function setMissing(missing: readonly MissingBlob[]): void {
    const { sending } = useCoreLive.getState();
    useCoreLive.setState({ missing: new Map(missing.filter(({ hash }) => !sending[hash]).map((m) => [m.hash, m])) });
}

/** How far the bytes of `hash` have come, or that they need not be spoken of any more. */
export function setSending(hash: string, at: { sent: number; size: number } | null): void {
    const { [hash]: _, ...others } = useCoreLive.getState().sending;
    useCoreLive.setState({ sending: at ? { ...others, [hash]: at } : others });
}

/** In percent, how far bytes on their way have come: only of a file large enough to wait for. */
export function sentShare(sending: { sent: number; size: number } | undefined): number | null {
    return sending && sending.size > WAITED_FOR ? Math.round((100 * sending.sent) / sending.size) : null;
}

/** Bytes that take long enough to say so: what is smaller is there at once, and a line for it only makes its card jump. */
const WAITED_FOR = 4 * 1024 * 1024;

/**
 * Read the blobs the patch lacks again, after this page sent some bytes.
 * Resolves to false, and keeps what is shown, when the engine did not answer.
 */
export async function refreshMissing(session: CoreSession): Promise<boolean> {
    const missing = await session.missingBlobs();
    if (!missing) return false;
    setMissing(missing);
    return true;
}

/**
 * Start or hold the engine's sound: the transport pill's button and Space on
 * the canvas. Shown at once; the engine's `audio muted|unmuted` confirms it.
 * Does nothing when the engine plays on no device.
 */
export function toggleCoreSound(session: CoreSession | null): void {
    const audio = useCoreLive.getState().audio;
    if (session && audio) void holdCoreSound(session, !audio.muted);
}

/** Hold the engine's sound, or give it back; asked for again it changes nothing. Resolves to the engine's answer. */
export async function holdCoreSound(session: CoreSession, muted: boolean): Promise<CoreAnswer> {
    const audio = useCoreLive.getState().audio;
    if (!audio) return { ok: false, lines: [], reasons: ['the engine plays on no sound card'] };
    if (audio.muted === muted) return { ok: true, lines: [], reasons: [] };
    useCoreLive.setState({ audio: { ...audio, muted } });
    const { audio: said, answer } = await session.mute(muted);
    if (said) useCoreLive.setState({ audio: said });
    else if (!answer.ok) useCoreLive.setState({ audio });
    return answer;
}

/** The level that is on its way to the engine, and the engine's session. */
let wanted: { level: number; session: CoreSession } | null = null;
let sending: Promise<unknown> | null = null;

/** What to wait for before the patch moves to another output, if anything: a level on its way was meant for this one. */
export function coreLevelsSent(): Promise<unknown> | null {
    return sending;
}

/** What the engine says, at the level that is on its way to it: a slider that is drawn does not jump back. */
function atAskedLevel(audio: CoreAudio | null): CoreAudio | null {
    return audio && wanted ? { ...audio, level: wanted.level } : audio;
}

/**
 * Play the patch this loud on its card, from 0 to 1. Shown at once; of a
 * slider that is drawn, only the last place waits for the engine. Resolves to
 * the engine's answer, or `null` when an earlier call asks for it.
 */
export async function setCoreLevel(session: CoreSession, level: number): Promise<CoreAnswer | null> {
    const asking = wanted !== null;
    wanted = { level, session };
    useCoreLive.setState({ audio: atAskedLevel(useCoreLive.getState().audio) });
    if (asking) return null;
    const sent = sendLevels();
    sending = sent.catch(() => undefined);
    return sent;
}

async function sendLevels(): Promise<CoreAnswer | null> {
    try {
        while (wanted) {
            const now: { level: number; session: CoreSession } = wanted;
            const { audio, answer } = await now.session.level(now.level);
            if (wanted !== now) continue;
            wanted = null;
            if (audio) useCoreLive.setState({ audio });
            return answer;
        }
        return null;
    } finally {
        wanted = null;
        sending = null;
    }
}
