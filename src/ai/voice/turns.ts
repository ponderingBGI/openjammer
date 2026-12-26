/**
 * Talking back and forth with an assistant that holds no calls of its own: it
 * hears the person all the while, a pause says they are done, and what it
 * answers is said aloud. To the patch it is a call like any other.
 */

import { useAskStore } from '../../store/askStore';
import type { Call } from '../assistant/call';
import { atRate, base64, liveEar, RATE, type LiveEar } from './ear';
import type { CallLine, Take } from './talkback';
import { readyVoice, speak, type Spoken } from './voice';

/** What is judged at once. */
const FRAME_S = 0.02;
/** So long above the room is somebody who speaks, and so long below it somebody who is done. */
const BEGINS_S = 0.1;
const ENDS_S = 0.8;
/** The first sound of a word is softer than what gives it away. */
const BEFORE_S = 0.3;
/** Longer than anybody asks. */
const MOST_S = 30;
/** Softer than this is nobody, however quiet the room; and so much louder than the room is somebody. */
const LEAST = 0.01;
const OVER_ROOM = 3;
/** How much of an answer is said: the rest can be read. */
const SAID_AT_MOST = 260;
const PEAK = 0.5;
/** How much goes to the engine at once. */
const PIECE_S = 0.5;

/** Finds where somebody speaks in what a microphone hears. `onBegin` and `onSound` tell of it as it goes, `onDone` when they paused. */
export function pauses(on: { begin: () => void; sound: (piece: Float32Array, rate: number) => void; done: () => void }) {
    let room = LEAST / OVER_ROOM;
    let before: Float32Array[] = [];
    let speaking = false;
    let loud = 0;
    let quiet = 0;
    let lasted = 0;
    let rest = new Float32Array(0);

    function judge(frame: Float32Array, rate: number): void {
        const level = Math.sqrt(frame.reduce((sum, x) => sum + x * x, 0) / frame.length);
        const somebody = level > Math.max(LEAST, room * OVER_ROOM);
        // The room is known from the pauses: quickly when it gets quieter, slowly when it gets louder.
        room += (level - room) * (level < room ? 0.2 : somebody ? 0.001 : 0.02);
        if (!speaking) {
            before = [...before.slice(1 - Math.round(BEFORE_S / FRAME_S)), frame];
            loud = somebody ? loud + FRAME_S : 0;
            if (loud < BEGINS_S) return;
            speaking = true;
            quiet = lasted = 0;
            on.begin();
            for (const one of before) on.sound(one, rate);
            before = [];
            return;
        }
        on.sound(frame, rate);
        lasted += FRAME_S;
        quiet = somebody ? 0 : quiet + FRAME_S;
        if (quiet < ENDS_S && lasted < MOST_S) return;
        speaking = false;
        loud = 0;
        on.done();
    }

    return (sound: Float32Array, rate: number): void => {
        const all = new Float32Array(rest.length + sound.length);
        all.set(rest);
        all.set(sound, rest.length);
        const size = Math.round(FRAME_S * rate);
        let at = 0;
        for (; at + size <= all.length; at += size) judge(all.slice(at, at + size), rate);
        rest = all.slice(at);
    };
}

/** The start of an answer, up to the end of a sentence. */
export function aloud(text: string): string {
    const words = text.replace(/\s+/g, ' ').trim();
    if (words.length <= SAID_AT_MOST) return words;
    const start = words.slice(0, SAID_AT_MOST);
    const end = Math.max(...['. ', '? ', ': ', '; '].map((stop) => start.lastIndexOf(stop)));
    return end > 40 ? start.slice(0, end + 1) : `${start.slice(0, start.lastIndexOf(' '))}.`;
}

/** What became of an ask: its answer, or undefined when it was stopped. */
function outcome(id: number, onHeard: () => void): Promise<{ text: string; failed: boolean } | undefined> {
    return new Promise((resolve) => {
        let heard = false;
        const look = () => {
            const ask = useAskStore.getState().asks.find((one) => one.id === id);
            if (ask?.phase === 'hearing') return;
            if (ask?.phase === 'working') {
                // Telling it changes the asks, which comes back here.
                const first = !heard;
                heard = true;
                if (first) onHeard();
                return;
            }
            off();
            resolve(ask && { text: ask.text, failed: ask.phase === 'failed' });
        };
        const off = useAskStore.subscribe(look);
        look();
    });
}

/** A call whose words are seen as well: what each says, as far as it is known. */
export interface WordedLine extends CallLine {
    onWords: (who: 'they' | 'it', words: string) => void;
}

/** Their words while they speak: that they do is known before what they say. */
export const SPEAKS = '…';

/** With tests' own ears and voice in place of these. */
const OURS = { ears: liveEar as () => LiveEar | null, ready: readyVoice, speak };

export function talkInTurns(line: WordedLine, onTake: (take: Take) => number | null, { ears, ready, speak: say } = OURS): Call {
    let over = false;
    let pieces: Float32Array[] = [];
    let rate = RATE;
    let ear: LiveEar | null = null;
    /** Ears that still think about what they heard last. */
    let busy: Promise<unknown> | undefined;
    /** Counts what the person began to say: an answer to something older is not said over it. */
    let turn = 0;

    void ready();
    line.onUp();

    function pour({ sound, rate: from }: Spoken): void {
        const peak = sound.reduce((most, x) => Math.max(most, Math.abs(x)), 0);
        const whole = atRate(sound, from, line.rate).map((x) => (x * PEAK) / Math.max(peak, 0.05));
        const size = Math.round(PIECE_S * line.rate);
        for (let at = 0; at < whole.length; at += size) line.onVoice(base64(new Uint8Array(whole.slice(at, at + size).buffer)));
    }

    async function answer(id: number, mine: number): Promise<void> {
        let told = false;
        const saidThen = () => {
            if (told) return;
            told = true;
            const words = useAskStore.getState().asks.find((one) => one.id === id)?.words;
            if (mine === turn) line.onWords('they', words ?? '');
        };
        const now = await outcome(id, () => {
            line.signal('heard');
            saidThen();
        });
        if (over || !now) return;
        // Nobody spoke after all: a cough, a chair. Nothing is said of it.
        if (now.failed && useAskStore.getState().asks.find((one) => one.id === id)?.unheard) {
            if (mine === turn) line.onWords('they', '');
            return useAskStore.getState().clear(id);
        }
        // A command by its name is done before anybody works on it.
        saidThen();
        if (mine === turn) line.onWords('it', now.text || 'Done.');
        const spoken = mine === turn && now.text ? await say(aloud(now.text)) : null;
        if (over) return;
        if (spoken && mine === turn) pour(spoken);
        else line.signal(now.failed ? 'failed' : 'done');
    }

    const listen = pauses({
        begin: () => {
            turn++;
            line.onHush();
            line.onWords('they', SPEAKS);
            pieces = [];
            ear = busy ? null : ears();
        },
        sound: (piece, at) => {
            rate = at;
            pieces.push(piece);
            ear?.hear(piece, at);
        },
        done: () => {
            const whole = new Float32Array(pieces.reduce((sum, { length }) => sum + length, 0));
            pieces.reduce((at, piece) => (whole.set(piece, at), at + piece.length), 0);
            const words = ear?.stop();
            ear = null;
            busy = words?.finally(() => (busy = undefined));
            const id = onTake({ sound: atRate(whole, rate, RATE), words });
            if (id !== null) void answer(id, turn);
            else line.onWords('they', '');
        },
    });
    return {
        hear: (sound, at) => {
            if (!over) listen(sound, at);
        },
        stop: () => {
            over = true;
            void ear?.stop();
        },
    };
}
