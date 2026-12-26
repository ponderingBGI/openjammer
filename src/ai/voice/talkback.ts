/**
 * The microphone of the patch, for the assistant: while the button of an
 * `audio.talkback` is held, what it lets through on `said` is what the person
 * asks. The engine has the microphone, so it works on a stage, where a page
 * could not open it, and it goes where the wires say. How it went comes back
 * into the node as a sound for whoever has no screen, and in a call so does the
 * voice of the assistant.
 */

import type { CoreGraphBinding } from '../../core/coreGraph';
import type { CoreSession } from '../../core/CoreSession';
import type { CoreValueHub } from '../../core/coreValues';
import { useGraphStore } from '../../store/graphStore';
import { useAskStore } from '../../store/askStore';
import { levelOf, levelsOf, thinkAt, useAccount } from '../ask/account';
import type { Call } from '../assistant/call';
import { atRate, liveEar, RATE, samplesOf, type LiveEar } from './ear';
import { saying } from './loudness';
import { loudest } from './microphone';
import { CUE_KIND } from '../../core/cue';
import { splitRef } from '../../core/protocol';

export const TALKBACK = 'audio.talkback';

/** How often what is said is fetched: the engine keeps two seconds. */
export const EVERY_MS = 60;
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

/** How long a room goes on with what was said in it. */
export const RINGS_MS = 400;

type Engine = Pick<CoreSession, 'tap' | 'pour' | 'on' | 'fire' | 'values'>;

/** A call with the assistant, as whoever has the microphone and the loudspeaker takes part in it. */
export interface CallLine {
    /** What the patch runs at. */
    rate: number;
    onUp: () => void;
    /** A piece of what it says, for {@link CoreSession.pour}. */
    onVoice: (sound: string) => void;
    /** What it still had to say is not said: they speak. */
    onHush: () => void;
    /** One of the short notes. */
    signal: (what: 'heard' | 'done' | 'failed') => void;
    /** It is over without anybody here having ended it. */
    onEnd: () => void;
    /** The button is pressed again: their microphone is muted, or open again. */
    press: () => void;
    /** It is over, and what it was at with it. */
    hangUp: () => void;
}
export interface Begun extends Call {
    /** It cannot go on, and why. */
    lost: (why: string) => void;
    /** Their microphone is muted now, or open again. It goes on with what it is at, and answers. */
    mute: (on: boolean) => void;
}
export type OnCall = (line: CallLine) => Begun;

/** Hear the person by the computer's own microphone, until what it gives is called. */
export type Listens = (onPiece: (sound: Float32Array, rate: number) => void, onGone: () => void) => Promise<() => void>;

/** Whether the voice of `node` comes out where the music does, so that the microphone hears it too: it goes anywhere but to headphones. */
export const inTheRoom = ({ patch }: Pick<CoreSession, 'patch'>, node: string): boolean =>
    [...patch.wires].some(([to, from]) => from === `${node}.ears` && patch.nodes.get(splitRef(to)[0])?.kind !== CUE_KIND);

/** One such node: hears it until it is stopped. */
export function followOne(node: string, engine: Engine, onTake: (take: Take) => number | null, ears: () => LiveEar | null = liveEar, onCall?: OnCall, aloud: () => boolean = () => false, own?: { wired: () => boolean; listen: Listens }): () => void {
    const said = `${node}.said`;
    const voice = `${node}.voice`;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** The frame after the last one that was fetched. */
    let next: number | undefined;
    let over = false;
    let talking = false;
    let calling = false;
    let busy = false;
    let pieces: Float32Array[] | null = null;
    let rate = 0;
    let ear: LiveEar | null = null;
    /** The call that is on, and how many there were. */
    let call: Begun | null = null;
    let calls = 0;
    /** The call goes on, and does not hear them. */
    let muted = false;
    /** It is not known yet from where on the call hears. */
    let opening = false;
    /** What it says itself, which fills the room. */
    const itself = saying();

    const signal = (what: 'heard' | 'done' | 'failed' | 'ended') => void engine.fire(`${node}.${what}`);

    /** With no microphone wired to it, the computer's own is open for as long as somebody talks. */
    let shut: (() => void) | null = null;
    let asked = false;
    async function listen(on: boolean): Promise<void> {
        if (!on) {
            asked = false;
            shut?.();
            shut = null;
        } else if (own && !asked && !own.wired()) {
            asked = true;
            const gone = (why: string) => call?.lost(why);
            shut = await own.listen(take, () => gone('The microphone is gone.')).catch((error: unknown) => {
                gone(error instanceof Error ? error.message : String(error));
                return null;
            });
            if (over || !asked) void listen(false);
        }
    }

    /**
     * Fetch what came since. Only while somebody talks: each fetch keeps the
     * engine from its sound for a moment. As they begin it is all the engine has
     * kept, so that no first word is lost: before it there is silence, and that is let go.
     */
    async function fetch(): Promise<void> {
        if (asked) return;
        const piece = await engine.tap(said, next ?? (pieces ? 0 : undefined)).catch(() => null);
        if (!piece) return;
        next = piece.frame + piece.samples.length / Math.max(1, piece.channels);
        if (pieces || call) take(piece.channels > 1 ? piece.samples.filter((_, i) => i % piece.channels === 0) : piece.samples, piece.rate);
    }

    /** What was said until now is nothing the call is to hear. */
    async function fromNow(): Promise<void> {
        opening = true;
        const piece = await engine.tap(said).catch(() => null);
        if (piece) next = piece.frame + piece.samples.length / Math.max(1, piece.channels);
        opening = false;
    }

    /** A piece of what they say. */
    function take(sound: Float32Array, from: number): void {
        // It would take its own voice for theirs, and stop to listen to it.
        if (call && !muted) return call.hear(itself.heard(RINGS_MS) && aloud() ? new Float32Array(sound.length) : sound, from);
        if (!pieces) return;
        if (!pieces.length) {
            const first = sound.findIndex((x) => x !== 0);
            if (first < 0) return;
            sound = sound.subarray(first);
        }
        rate = from;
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
        const on = talking && !calling;
        if (on && !pieces) {
            pieces = [];
            ear = ears();
        }
        const inCall = call !== null && !muted && !opening;
        if (talking || inCall) await listen(true);
        if (pieces || inCall) await fetch();
        if (!on && pieces && !inCall) finish();
        if (!talking && !inCall) await listen(false);
        busy = false;
        if (!over && (talking || pieces || call)) timer = setTimeout(() => void step(), EVERY_MS);
    }

    /** The button of the call was pressed, or the other side let go of it. */
    async function ring(on: boolean): Promise<void> {
        if (call) {
            // Pressed again, it only stops to hear them.
            muted = !on;
            call.mute(muted);
            if (on) signal('heard');
            if (on) await fromNow();
            return void step();
        }
        const mine = ++calls;
        muted = false;
        if (!on) return void engine.pour(voice, 'stop').catch(() => null);
        // What was being said before is no ask of its own any more.
        pieces = null;
        ear = null;
        const open = onCall && (await engine.pour(voice).catch(() => null));
        if (mine !== calls || over) return;
        const end = () => {
            if (mine !== calls) return;
            calls++;
            call = null;
            signal('ended');
            signal('failed');
        };
        if (!open) return end();
        call = onCall!({
            rate: open.rate,
            onUp: () => signal('heard'),
            onVoice: (sound) => {
                itself.add(samplesOf(sound), open.rate);
                void engine.pour(voice, sound).catch(() => null);
            },
            onHush: () => {
                itself.hush();
                void engine.pour(voice, 'stop').catch(() => null);
            },
            signal,
            onEnd: end,
            press: () => void engine.fire(`${node}.call`),
            hangUp: () => {
                if (mine !== calls) return;
                calls++;
                call?.stop();
                call = null;
                if (calling) signal('ended');
                void engine.pour(voice, 'stop').catch(() => null);
            },
        });
        await fromNow();
        void step();
    }

    const hearCall = (text: string | undefined) => {
        const now = Number(text ?? 0) > 0;
        if (now === calling) return;
        calling = now;
        void ring(now);
    };
    const hear = (text: string | undefined) => {
        const now = Number(text ?? 0) > 0;
        if (now === talking) return;
        talking = now;
        void step();
    };
    const off = engine.on('value', (ref, value) => {
        if (ref === `${node}.talking`) hear(String(value));
        else if (ref === `${node}.calling`) hearCall(String(value));
    });
    hearCall(engine.values.get(`${node}.calling`));
    hear(engine.values.get(`${node}.talking`));
    void step();
    return () => {
        over = true;
        calls++;
        call?.stop();
        void listen(false);
        clearTimeout(timer);
        off();
    };
}

/** A knob is turned past several levels on its way. */
const RESTS_MS = 250;

/** What turns `thinking` sets how long the assistant thinks. Only as it is turned: where it stood as the patch was opened is not what they chose last. */
export function followThinking(node: string, engine: Pick<Engine, 'on'>): () => void {
    let was: number | undefined;
    let rests: ReturnType<typeof setTimeout> | undefined;
    const off = engine.on('value', (ref, value) => {
        if (ref !== `${node}.thinks`) return;
        const now = Number(value);
        const turned = was !== undefined && now !== was;
        was = now;
        if (!turned) return;
        clearTimeout(rests);
        rests = setTimeout(() => {
            const { account } = useAccount.getState();
            const levels = account ? levelsOf(account) : [];
            const to = levels[Math.round(now * (levels.length - 1))];
            if (account && to && to.id !== levelOf(account)) thinkAt(account, to.id);
        }, RESTS_MS);
    });
    return () => {
        clearTimeout(rests);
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

/** The card of the patch that somebody can talk through: what they are told goes somewhere. */
export const talkbackOf = ({ patch }: Pick<CoreSession, 'patch'>): string | undefined =>
    [...patch.nodes].find(([id, { kind }]) => kind === TALKBACK && [...patch.wires.values()].includes(`${id}.ears`))?.[0];

/** Follow every talkback of the patch as they come and go. `onSome` is told when there is one: somebody is going to talk. */
export function followTalkbacks(binding: Pick<CoreGraphBinding, 'model'>, engine: Engine, hub: Pick<CoreValueHub, 'subscribe'>, onTake: (take: Take) => number | null, onCall: OnCall, onSome: () => void, listen?: Listens): () => void {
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
            const unwatch = [hub.subscribe(`${id}.talking`, () => {}), hub.subscribe(`${id}.calling`, () => {}), hub.subscribe(`${id}.thinks`, () => {}), followThinking(id, engine)];
            const stop = followOne(id, engine, onTake, liveEar, onCall, () => inTheRoom(binding.model(), id), listen && { wired: () => binding.model().patch.wires.has(`${id}.audio`), listen });
            followed.set(id, () => {
                stop();
                unwatch.forEach((off) => off());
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
