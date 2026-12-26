/**
 * What the microphones on the canvas hear goes into the ink (`song/ink.ts`):
 * each `audio.in` has an ear (`song/soundInk.ts`), which is given every sample
 * the engine heard (`tap`), so what is kept is what was sung, on the beat it
 * was sung on. What a track records itself is not kept twice (in a page it
 * records none: a take there is this ink, `playInk.ts`), and neither is
 * what two microphones hear of one input: it goes to the one that was chosen last.
 *
 * With loudspeakers a microphone hears the song too. Of each phrase it can be
 * asked whether that is all there is in it (`song/songAgain.ts`).
 *
 * A voice comes later into the engine than the song it is sung to: by as much
 * as the song is on its way to the ear, and the voice on its way in. Both are
 * taken off.
 */

import { Ear, type Take } from '../song/soundInk';
import { Slowly, SongAgain } from '../song/songAgain';
import { tempoSungTo, useInk } from '../song/ink';
import { playsTrack } from '../song/beginSong';
import { DEFAULT_PPQ as PPQ } from '../song/time';
import { tempoNow, useArrangementStore } from '../store/arrangementStore';
import { useEditingContextStore } from '../store/editingContextStore';
import { useGraphStore } from '../store/graphStore';
import { useCoreLive } from './coreLiveStore';
import { inWebCore } from './coreSwitch';
import type { CoreSession } from './CoreSession';
import { heardOf } from './coreSong';
import { talksAside } from './microphones';
import { goesIntoLoop } from './looperTakes';
import { splitRef, type CoreDoc } from './protocol';
import { SongBeside } from './songBeside';
import { firstTransport, parseTransportLine, type CoreTransportState } from './coreTransport';

const INPUT_KIND = 'audio.in';
/** What only measures a sound: nobody sings to these. */
const MEASURES = new Set(['audio.tuner', 'audio.level', 'audio.envelope']);
/** How often it listens, and how often it asks how far the engine is ahead of the ear, in ms. */
const LISTENS = 50;
const ASKS = 1000;
/** How often it hears what the song played, in ms: the engine keeps two seconds of it. */
const HEARS_SONG = 400;
/** As far as this from where the song would have gone on to, in seconds, it is another pass of a loop, or somewhere else. */
const LOST = 0.4;
/** Nearer than this to an edge of the punch, in beats, it is on it. */
const NEAR = 0.001;
/** So long after Stop what was sung to the song may ring on, in seconds. */
const RINGS = 1.5;
/** The song has begun this soon after Play, in seconds, also where something is kept for it first. */
const BEGUN = 2;

interface Said {
    frame: number;
    beats: number;
    bpm: number;
    state: CoreTransportState;
    loop?: [number, number];
}

/** Where the song is at a frame of the engine's clock, from what its transport said around then. */
export class SongClock {
    private said: Said[] = [];

    hear(rest: string): void {
        const status = parseTransportLine(rest);
        const frame = Number(/\bframe=(\d+)/.exec(rest)?.[1]);
        if (!status || !Number.isFinite(frame)) return;
        const loop = /\bloop=([\d.]+)-([\d.]+)/.exec(rest);
        // A song that was opened again counts from its start.
        this.said = this.said.filter((one) => one.frame < frame).slice(-200);
        this.said.push({ frame, beats: status.position, bpm: status.bpm, state: status.state, ...(loop ? { loop: [Number(loop[1]), Number(loop[2])] } : {}) });
    }

    get bpm(): number {
        return this.said.at(-1)?.bpm ?? 120;
    }

    /** The beat at `frame`, or null while the song stands. */
    at(frame: number, rate: number): number | null {
        let at = this.said.length - 1;
        while (at >= 0 && this.said[at]!.frame > frame) at--;
        const last = this.said[at];
        const next = this.said[at + 1];
        const on = (from: Said) => from.beats + ((frame - from.frame) * from.bpm) / 60 / rate;
        if (last?.state === 'playing') {
            const beats = on(last);
            const [from, to] = last.loop ?? [0, 0];
            return to > from && last.beats < to && beats >= to ? from + ((beats - to) % (to - from)) : beats;
        }
        // It began to play a moment after this frame, or just before it: it says so a little later.
        if (next?.state !== 'playing' || (next.frame - frame) / rate > LOST) return null;
        const beats = on(next);
        return last && last.state !== 'counting' && last.state !== 'waiting' && beats < last.beats ? null : beats;
    }
}

/** One ear, at one microphone. */
interface Hearing {
    ref: string;
    /** The frame to ask for next. */
    next?: number;
    ear: Ear | null;
    /** What it heard last, to be compared with the song, and what that says of its phrase. */
    heard?: Slowly;
    again?: SongAgain;
    /** Its phrase in the ink, by how many frames it came in late, whether the song rolled as it began, and whether it goes on from the one before without a gap. */
    phrase?: { id: number; take: Take; late: number; rolling: boolean; goesOn: boolean };
    /** Since when the song stands still under a phrase that was sung to it. */
    stopped?: number;
    /** The frame the last phrase ended at. */
    ended?: number;
    /** Until where the place in the song was looked at. */
    seen: number;
    busy: boolean;
}

/** Whether a microphone is off, as the engine takes it. */
const isOff = (sets: ReadonlyMap<string, string>): boolean => Number(sets.get('mute') ?? 0) >= 0.5;

/** Whether the microphone `input` is there to be measured only: a guitar being tuned is no take. */
function onlyMeasured(patch: CoreDoc, input: string): boolean {
    const into = [...patch.wires].filter(([, from]) => splitRef(from)[0] === input).map(([to]) => String(patch.nodes.get(splitRef(to)[0])?.kind));
    return into.length > 0 && into.every((kind) => MEASURES.has(kind));
}

/** The microphones that hear the same input as `mic`, itself too: one sound is one take. */
function sameInput(patch: CoreDoc, mic: string): string[] {
    const channel = (sets: ReadonlyMap<string, string>) => Number(sets.get('channel') ?? 1);
    const hears = channel(patch.nodes.get(mic)!.sets);
    return [...patch.nodes].flatMap(([id, { kind, sets }]) => (id === mic || (kind === INPUT_KIND && channel(sets) === hears && !isOff(sets) && !onlyMeasured(patch, id)) ? [id] : []));
}

/** Whether the microphone `input` is wired to an Assistant card. */
const saidToCard = (patch: CoreDoc, input: string): boolean => [...patch.wires].some(([to, from]) => splitRef(from)[0] === input && patch.nodes.get(splitRef(to)[0])?.kind === 'audio.talkback');

/** Whether a microphone is chosen, by its card or by its lane. */
const isChosen = (mic: string): boolean =>
    useGraphStore.getState().selectedNodeIds.has(mic) || useEditingContextStore.getState().viewports.arrangement.selection.trackIds.some((track) => playsTrack(mic, track));

/** Listens `every` so many ms. */
export function attachSoundInk(session: Pick<CoreSession, 'status' | 'patch' | 'kinds' | 'tap' | 'time' | 'on'>, every = LISTENS): () => void {
    const clock = new SongClock();
    const hearings = new Map<string, Hearing>();
    /** How many frames the engine is ahead of what is heard. */
    let ahead = 0;
    let asked = -Infinity;
    /** The microphone that was chosen last. */
    let chosen: string | undefined;
    let gone = false;
    const beside = new SongBeside(session);
    let heardSong = -Infinity;

    const ticksPerBeat = () => useArrangementStore.getState().arrangement?.ppq ?? PPQ;
    /** Where a take of what is sung begins and ends inside the song, in beats. */
    const punch = (): number[] => {
        const { isRecording, punchEnabled, arrangement } = useArrangementStore.getState();
        const range = isRecording && punchEnabled ? arrangement?.locations?.find(({ kind }) => kind === 'punch') : undefined;
        return range?.endTick === undefined ? [] : [range.startTick / ticksPerBeat(), range.endTick / ticksPerBeat()];
    };
    /** Whether the engine records this microphone into its track. A page's engine records no sound. */
    const isTaken = (node: string) => !inWebCore() && isArmed(node);
    const isArmed = (node: string) => {
        const { isRecording, armedTrackIds } = useArrangementStore.getState();
        return isRecording && armedTrackIds.some((track) => playsTrack(node, track));
    };
    /** How many frames later than the song it is sung to a voice comes into the engine. */
    const lateness = (rate: number) => ahead + ((useCoreLive.getState().input?.latencyMs ?? 0) / 1000) * rate;

    const begins = (node: string, hearing: Hearing, take: Take) => {
        const same = sameInput(session.patch, node);
        if (same.some(isTaken) || (same.find(isArmed) ?? (chosen !== undefined && same.includes(chosen) ? chosen : same.at(-1))) !== node) return;
        const { playheadTick, playOriginTick, transportPending } = useArrangementStore.getState();
        const late = lateness(take.rate);
        let from = take.at + take.lead - late;
        const goesOn = hearing.ended === take.at + take.lead;
        let beats = clock.at(from, take.rate);
        if (beats !== null && beats < 0) {
            // Sung before the song's start: it begins there on its beat, and what came before is in its lead.
            const early = Math.round(((-beats * 60) / clock.bpm) * take.rate);
            take.lead += early;
            from += early;
            beats = 0;
        }
        const ppq = ticksPerBeat();
        const again = (hearing.again = new SongAgain(hearing.heard!, goesOn ? take.at + take.lead : take.at));
        let only: Promise<boolean> | undefined;
        take.onlySong = () => (only ??= (async () => {
            const { ear } = hearing;
            take.stop();
            await beside.hear([...hearings.keys()]);
            again.look(beside.beside(node), ear!.quiet, take.at + take.frames);
            return again.only;
        })());
        const place = {
            rolling: beats !== null,
            tick: beats === null ? (transportPending === 'seek' ? playOriginTick : playheadTick) : beats * ppq,
            ticksPerMs: ((tempoNow() ?? 120) * ppq) / 60000,
            looped: goesIntoLoop(session, node) || undefined,
        };
        hearing.phrase = { id: useInk.getState().sound(node, take, performance.now(), place), take, late, rolling: beats !== null, goesOn };
        hearing.seen = from;
    };
    const told = (node: string, hearing: Hearing, take: Take) => {
        if (!take.over) begins(node, hearing, take);
        else if (hearing.phrase?.take === take) {
            hearing.ended = take.at + take.frames;
            const { phrases, aside, turned } = useInk.getState();
            const phrase = [...phrases, ...aside].find((one) => one.id === hearing.phrase!.id);
            turned(hearing.phrase.id, phrase && { bpm: tempoSungTo(phrase) });
            delete hearing.phrase;
        }
    };

    /** In a page a take is what the ear hears of it: all of it, from where the song is recorded on, or from the punch, to where that ends. */
    const record = (node: string, { ear }: Hearing, rate: number) => {
        if (!inWebCore() || !ear) return;
        const { recordStartTick } = useArrangementStore.getState();
        const late = lateness(rate);
        const beats = isArmed(node) ? clock.at(ear.next - late, rate) : null;
        if (beats === null) return ear.rest(ear.next);
        const [from, to] = punch();
        const since = (beat: number) => Math.round(ear.next - ((beats - beat) * 60 * rate) / clock.bpm);
        if (to !== undefined && beats >= to) ear.rest(since(to));
        else if (from === undefined || beats >= from) ear.record(since(from ?? Math.min(beats, (recordStartTick ?? 0) / ticksPerBeat())));
    };
    /** Where the song went elsewhere under a phrase, or began to play, the phrase ends and the next begins. One that rings on after the stop is still the same. */
    const follow = (hearing: Hearing) => {
        const { phrase, ear } = hearing;
        if (!phrase || !ear || ear.take !== phrase.take) return;
        const { rate } = phrase.take;
        const to = ear.next - phrase.late;
        // It rings on after Stop, but what is said then is no longer the song's.
        if (phrase.rolling && clock.at(to, rate) === null) {
            hearing.stopped ??= to;
            if (to - hearing.stopped < RINGS * rate) return;
            ear.cut(Math.round(hearing.stopped + RINGS * rate + phrase.late));
            return;
        }
        delete hearing.stopped;
        // What began before the song did ends where that begins, also where it is told only later how near that was.
        const was = phrase.rolling ? clock.at(hearing.seen, rate) : null;
        const edges = punch();
        const turned = (frame: number) => {
            const beats = clock.at(frame, rate);
            return beats !== null && (was === null || edges.some((edge) => was < edge - NEAR && beats >= edge) || Math.abs(((beats - was) * 60) / clock.bpm - (frame - hearing.seen) / rate) > LOST);
        };
        if (!turned(to)) {
            hearing.seen = Math.max(hearing.seen, to - LOST * rate);
            return;
        }
        let [before, after] = [hearing.seen, to];
        while (after - before > 1) {
            const middle = Math.floor((before + after) / 2);
            if (turned(middle)) after = middle;
            else before = middle;
        }
        // Sung on over Play: what came before was kept with the press, and this is only what it took
        // the song to begin; in a count-in, it is a breath or a pickup. It stays in the lead of what comes now.
        if (was === null && (phrase.goesOn || useArrangementStore.getState().isRecording) && phrase.take.seconds < BEGUN) useInk.getState().wipe(phrase.id);
        ear.cut(Math.round(after + phrase.late));
    };

    const listen = async (node: string, hearing: Hearing) => {
        if (hearing.busy) return;
        hearing.busy = true;
        try {
            const piece = await session.tap(hearing.ref, hearing.next);
            if (!piece || hearings.get(node) !== hearing) return;
            // The first answer only says from where on it listens.
            hearing.next = piece.frame + piece.samples.length / piece.channels;
            if (!piece.samples.length) return;
            hearing.ear ??= new Ear(piece.rate, piece.channels, (take) => told(node, hearing, take));
            // What is said to the assistant is no take, and one that goes on has a rest there. The engine keeps the voice
            // back itself (`aside`), and leaves what else is plugged in; not in a page, and not where a cable leads to a card for it.
            if (talksAside() && (inWebCore() || saidToCard(session.patch, node))) piece.samples.fill(0);
            (hearing.heard ??= new Slowly(piece.rate)).hear(piece.frame, piece.samples, piece.channels);
            // From its first sound to Stop it is one take, whatever pauses are in it.
            hearing.ear.along = clock.at(hearing.next - lateness(piece.rate), piece.rate) !== null;
            hearing.ear.hear(piece.frame, piece.samples);
            record(node, hearing, piece.rate);
            follow(hearing);
        } finally {
            hearing.busy = false;
        }
    };
    const quit = (node: string) => {
        hearings.get(node)?.ear?.lost();
        hearings.delete(node);
    };

    const tick = async () => {
        const open = session.status === 'live' && useCoreLive.getState().input !== null;
        const mics = open ? [...session.patch.nodes].filter(([id, node]) => node.kind === INPUT_KIND && !isOff(node.sets) && !onlyMeasured(session.patch, id)).map(([id]) => id) : [];
        for (const node of [...hearings.keys()]) if (!mics.includes(node) || hearings.get(node)!.ref !== heardOf(session.patch, node)) quit(node);
        chosen = mics.find(isChosen) ?? chosen;
        if (!mics.length) return;
        for (const node of mics) if (!hearings.has(node)) hearings.set(node, { ref: heardOf(session.patch, node), ear: null, seen: 0, busy: false });
        if (performance.now() - asked > ASKS) {
            asked = performance.now();
            const time = await session.time();
            if (time) ahead = Math.max(0, time.made - time.heard);
        }
        if (performance.now() - heardSong > HEARS_SONG) {
            heardSong = performance.now();
            void beside.hear(mics).then(() => {
                for (const [node, { again, ear, phrase }] of hearings) if (phrase) again?.look(beside.beside(node), ear!.quiet);
            });
        }
        await Promise.all([...hearings].map(([node, hearing]) => listen(node, hearing)));
    };
    const run = async () => {
        await tick();
        if (!gone) timer = setTimeout(() => void run(), every);
    };
    let timer = setTimeout(() => void run(), every);

    const off = session.on('transport', (node, rest) => {
        if (node === firstTransport(session.patch)) clock.hear(rest);
    });
    return () => {
        gone = true;
        clearTimeout(timer);
        off();
        for (const node of [...hearings.keys()]) quit(node);
    };
}
