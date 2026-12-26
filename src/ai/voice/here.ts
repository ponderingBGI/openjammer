/**
 * Talking with the assistant with nothing on the canvas for it: by the
 * microphone and the speaker that are there. The engine has both on a desktop,
 * whatever card the person chose for it; in a browser the page opens them. On
 * a stage, where the audience is not to hear it, an `audio.talkback` takes
 * their place (`talkback.ts`).
 */

import type { CoreSession } from '../../core/CoreSession';
import { useAskStore } from '../../store/askStore';
import { borrowInput } from '../../core/coreInput';
import { inWebCore } from '../../core/coreSwitch';
import { base64, samplesOf } from './ear';
import { saying } from './loudness';
import { openMicrophone, takesOutMusic, whyNoMicrophone } from './microphone';
import { EVERY_MS, RINGS_MS, type Begun, type CallLine } from './talkback';

type Hears = (sound: Float32Array, rate: number) => void;

/** Where they talk. */
interface Room {
    /** What `say` takes. */
    rate: number;
    /** Whether its microphone hears what is said by its speaker. */
    echoes: boolean;
    /** Open the microphone until what this gives is called. Rejects with what they are told. */
    open: (onPiece: Hears, onGone: () => void) => Promise<() => void>;
    say: (samples: Float32Array) => void;
    hush: () => void;
    /** After what was said last. */
    close: () => void;
}

/** What comes a little late is still heard without a gap. */
const AHEAD_S = 0.06;
const CLOSES_MS = 500;
/** How often the engine is told that somebody still talks aside. */
const SAYS_MS = 400;

/** The short notes, as `audio.talkback` has them, and one for each end: how high each is. Soft, for they come over the music. */
const NOTES = { open: [660, 880], heard: [880], done: [660, 990], failed: [440, 330], closed: [880, 660] } as const;
const NOTE_S = 0.09;
const LOUD = 0.05;
/** A voice comes as loud as can be, and music leaves room above it: so much of it is right beside most. The Assistant card has a level of its own. */
const SOFTER = 0.35;

function noteOf(which: keyof typeof NOTES, rate: number): Float32Array {
    const highs = NOTES[which];
    const long = Math.round(NOTE_S * rate);
    return Float32Array.from({ length: long * (highs.length + 1) }, (_, i) => {
        // Each rings on under the next.
        return highs.reduce((sum, high, n) => {
            const at = i / rate - n * NOTE_S;
            const left = NOTE_S * 2 - at;
            if (at < 0 || left < 0) return sum;
            return sum + LOUD * Math.min(1, at / 0.006, left / 0.02) * Math.exp(-at / (NOTE_S * 0.6)) * Math.sin(2 * Math.PI * high * at);
        }, 0);
    });
}

/** The browser's own. */
function pageRoom(): Room {
    const context = new AudioContext();
    // Begun by a pad, no hand has touched the page.
    void context.resume();
    let next = 0;
    const playing = new Set<AudioBufferSourceNode>();
    return {
        rate: context.sampleRate,
        echoes: !takesOutMusic(),
        open: (onPiece, onGone) => openMicrophone(onPiece, onGone).catch((error: unknown) => Promise.reject(new Error(whyNoMicrophone(error)))),
        say: (samples) => {
            const buffer = context.createBuffer(1, samples.length, context.sampleRate);
            buffer.getChannelData(0).set(samples);
            const source = context.createBufferSource();
            source.buffer = buffer;
            source.connect(context.destination);
            if (next < context.currentTime) next = context.currentTime + AHEAD_S;
            source.start(next);
            next += buffer.duration;
            playing.add(source);
            source.onended = () => playing.delete(source);
        },
        hush: () => {
            for (const source of playing) source.stop();
            playing.clear();
            next = 0;
        },
        close: () => void setTimeout(() => void context.close(), CLOSES_MS),
    };
}

/** Whether what is said to the assistant is for the audience too. */
const letsThrough = ({ patch }: CoreSession) => [...patch.nodes.values()].some(({ kind, sets }) => kind === 'audio.talkback' && Number(sets.get('through') ?? 0) >= 0.5);

/** The engine's sound input, with no card for it. What is said meanwhile is for the assistant, and not for the song. */
async function engineEar(session: CoreSession, onPiece: Hears, onGone: () => void): Promise<() => void> {
    const shut = await borrowInput(session);
    let over = false;
    let next: number | undefined;
    let missed = 0;
    /** What the engine was told last, and when: it forgets it by itself, should this page be gone. */
    let aside = false;
    let told = 0;
    const keepAside = (on: boolean) => {
        if (on ? aside && performance.now() - told < SAYS_MS : !aside) return;
        [aside, told] = [on, performance.now()];
        void session.request(`aside ${on ? 'on' : 'off'}`);
    };
    const step = async () => {
        if (over) return;
        // Muted, they sing again. An Assistant card may let the audience hear what is asked.
        keepAside(!useAskStore.getState().talk?.muted && !letsThrough(session));
        const piece = await session.tap('input', next).catch(() => null);
        if (over) return;
        // One look may fail while the input is changed for another.
        missed = piece ? 0 : missed + 1;
        if (missed * EVERY_MS > 1_500) return onGone();
        if (piece) next = piece.frame + piece.samples.length;
        if (piece?.samples.length) onPiece(piece.samples, piece.rate);
        setTimeout(() => void step(), EVERY_MS);
    };
    void step();
    return () => {
        over = true;
        keepAside(false);
        shut();
    };
}

/** The engine's: its sound input and its main output, with no card for either. */
async function engineRoom(session: CoreSession): Promise<Room> {
    const there = await session.pour('output');
    if (!there) throw new Error('The engine plays nothing now.');
    return {
        rate: there.rate,
        echoes: true,
        open: (onPiece, onGone) => engineEar(session, onPiece, onGone),
        say: (samples) => void session.pour('output', base64(new Uint8Array(new Float32Array(samples).buffer))).catch(() => null),
        hush: () => void session.pour('output', 'stop').catch(() => null),
        close: () => {},
    };
}

/** Hear the person with no card for their microphone, until what this gives is called. Rejects with what they are told. */
export const listenHere = async (session: CoreSession, onPiece: Hears, onGone: () => void): Promise<() => void> => (inWebCore() ? openMicrophone(onPiece, onGone).catch((error: unknown) => Promise.reject(new Error(whyNoMicrophone(error)))) : engineEar(session, onPiece, onGone));

/** Begin a call by them, unless it is not `wanted` any more by the time there is a room for it. */
export async function talkHere(session: CoreSession, begin: (line: CallLine) => Begun, wanted: () => boolean = () => true, page = inWebCore()): Promise<void> {
    let room: Room | undefined;
    const itself = saying();
    let over = false;
    let shut: (() => void) | undefined;
    let muted = false;
    /** Counts how often the microphone was opened or shut: one that comes late is not wanted any more. */
    let opened = 0;
    /** A note is no word of theirs either. */
    const sign = (which: keyof typeof NOTES) => {
        if (!room) return;
        const note = noteOf(which, room.rate);
        itself.add(note, room.rate);
        room.say(note);
    };
    const end = () => {
        if (over) return;
        over = true;
        shut?.();
        room?.hush();
        if (!muted) sign('closed');
        room?.close();
    };
    const go = (there: Room): void => {
        room = there;
        const { rate, echoes, say, hush, open } = there;
        const call = begin({
            rate,
            onUp: () => sign('open'),
            onVoice: (sound) => {
                const samples = samplesOf(sound);
                itself.add(samples, rate);
                say(samples.map((sample) => sample * SOFTER));
            },
            onHush: () => {
                itself.hush();
                hush();
            },
            signal: sign,
            onEnd: end,
            press: () => {
                if (over) return;
                muted = !muted;
                call.mute(muted);
                sign(muted ? 'closed' : 'open');
                if (!muted) return listen();
                opened++;
                shut?.();
                shut = undefined;
            },
            hangUp: () => {
                call.stop();
                end();
            },
        });
        const listen = () => {
            const mine = ++opened;
            const wants = () => !over && mine === opened;
            open(
                (sound, from) => wants() && call.hear(echoes && itself.heard(RINGS_MS) ? new Float32Array(sound.length) : sound, from),
                () => wants() && call.lost('The microphone is gone.'),
            ).then(
                (close) => (wants() ? (shut = close) : close()),
                (error: unknown) => wants() && call.lost(error instanceof Error ? error.message : String(error)),
            );
        };
        listen();
    };
    if (page) return go(pageRoom());
    try {
        const there = await engineRoom(session);
        if (wanted()) go(there);
    } catch (error) {
        const nothing = () => {};
        if (wanted()) begin({ rate: 48_000, onUp: nothing, onVoice: nothing, onHush: nothing, signal: nothing, onEnd: nothing, press: nothing, hangUp: nothing }).lost(error instanceof Error ? error.message : String(error));
    }
}
