/**
 * What is played on this session goes into the ink (`song/ink.ts`): the notes
 * this page sends, to a keyboard or straight to an instrument that is hit, and
 * those another client or a MIDI input of the computer plays. A take the engine records is not kept twice.
 */

import { DRUM_CHANNEL } from '../midi/devices';
import { tempoNow, useArrangementStore } from '../store/arrangementStore';
import { useGraphStore } from '../store/graphStore';
import { useHistoryStore, type HistoryEntry } from '../store/historyStore';
import { useTrackLaneViewStore } from '../store/trackLaneViewStore';
import { playedFrom, playerOf, type Played } from '../song/beginSong';
import { roomOnAll, useInk, type InkPlace } from '../song/ink';
import { followLeft } from '../song/inkLeft';
import { followSong } from '../song/playInk';
import { followShow } from '../song/show';
import { STRIPS, type Strip } from '../song/strips';
import { followHands } from '../song/turns';
import { followPlaying } from '../song/hands';
import { DEFAULT_PPQ as PPQ, meterAt, timebase } from '../song/time';
import { COUNTING_IN } from '../song/transportFrame';
import type { Verb } from '../song/verbs';
import { splitStoreId } from './coreGroups';
import type { CoreSession } from './CoreSession';
import { parseNote, type CoreNote } from './coreLive';
import { padHasJob, padIsJoining } from './drumPads';
import { NOTE_OUTPUTS } from './keysModes';
import { PADS } from './kindPorts';
import { inputNamed, nodesHearingInput, type MidiInput } from './deviceEdits';
import { takenDown, takenUp } from '../song/takenNotes';
import { goesIntoLoop } from './looperTakes';
import { CORE_KIND_KEY } from './nodeKeys';
import { noteClock } from './noteClock';
import { openPatchKey } from './patchKey';
import { isTriedOut } from './tryOut';

const KEYBOARDS = new Set(['keys.in', 'midi.in']);
const SUSTAIN = 64;
const MOD_WHEEL = 1;

/** A note this little before the song begins is its first beat, struck early. */
const EARLY = PPQ / 2;

/** Where the song is at `now`, for a note that sounds then. `countedFrom` is when it began to count in. */
export function inkPlace(now: number, countedFrom: number): InkPlace {
    const { arrangement, isPlaying, isRecording, transportPending, transportMotion, playheadTick, playOriginTick, currentTick, countInBars } = useArrangementStore.getState();
    const ticksPerMs = ((tempoNow() ?? 120) * (arrangement?.ppq ?? PPQ)) / 60000;
    if (arrangement && isPlaying && transportPending !== 'play') {
        if (transportMotion !== COUNTING_IN) return { rolling: true, tick: currentTick(now), ticksPerMs };
        // The song stands where it will begin: a pick-up is as long before that as there is left to count.
        const tick = playheadTick - countInBars * meterAt(timebase(arrangement), playheadTick).ticksPerBar + (now - countedFrom) * ticksPerMs;
        if (tick >= -EARLY) return { rolling: true, tick, ticksPerMs };
    }
    // Play is asked for and the engine has not begun: what is struck now is played along (`playInk.ts` puts it where the song is once it has).
    if (arrangement && isPlaying && !isRecording && transportPending === 'play') return { rolling: true, tick: playOriginTick, ticksPerMs };
    // A place just pressed on the ruler counts before the engine has said it is there.
    const tick = transportPending === 'seek' ? playOriginTick : playheadTick;
    const { inside } = useTrackLaneViewStore.getState();
    const clip = inside && arrangement?.tracks.flatMap((track) => track.clips).find((item) => item.id === inside.clipId);
    return { rolling: false, tick, ticksPerMs, ...(clip && tick >= clip.startTick && tick < clip.startTick + clip.lengthTick && { inside: true }) };
}

/** What the engine records of a key that is `heard` at `tick`: on the tracks that are armed, and inside the punch. */
function takenBy<T extends { track?: string }>(heard: readonly T[], tick: number): (T & { track: string })[] {
    const { arrangement, isRecording, armedTrackIds, punchEnabled } = useArrangementStore.getState();
    if (!isRecording) return [];
    const punch = punchEnabled ? arrangement?.locations?.find((location) => location.kind === 'punch') : undefined;
    if (punch?.endTick !== undefined && (tick < punch.startTick || tick >= punch.endTick)) return [];
    return heard.filter((one): one is T & { track: string } => one.track !== undefined && armedTrackIds.includes(one.track));
}

/** The ids of the notes and clips a step of the history wrote into the song. */
function notesWritten(entry: HistoryEntry | undefined): Set<string> {
    const written = new Set<string>();
    const read = (verb: Verb) => {
        if (verb.kind === 'compound') verb.verbs.forEach(read);
        else if (verb.kind === 'addNote' && verb.note.id) written.add(verb.note.id);
        else if (verb.kind === 'addClip' && verb.clip.id) written.add(verb.clip.id);
        else if (verb.kind === 'addSource' && verb.source.kind === 'midi') for (const note of verb.source.notes) if (note.id) written.add(note.id);
    };
    for (const item of entry?.verbs ?? []) if (item.domain === 'arrangement') read(item.verb);
    return written;
}

/** A `note` request's words after the node: its own, or a MIDI message's bytes. */
export function noteOf(words: readonly string[]): CoreNote | null {
    if (words[0] !== 'midi') return parseNote(words);
    const [status = 0, a = 0, b = 0] = words.slice(1).map((byte) => parseInt(byte, 16));
    const channel = (status & 0x0f) + 1;
    switch (status & 0xf0) {
        case 0x90:
            return b ? { what: 'on', key: a, velocity: b / 127, channel } : { what: 'off', key: a, channel };
        case 0x80:
            return { what: 'off', key: a, channel };
        case 0xb0:
            return { what: 'cc', controller: a, amount: b / 127, channel };
        case 0xe0:
            return { what: 'bend', amount: Math.max(-1, (a + b * 128 - 8192) / 8191), channel };
        default:
            return null;
    }
}

/** The strips of the keyboard `node` that the card `instrument` hears, straight or added to those of another keyboard. */
function stripsHeard(node: string, instrument: string): Strip[] {
    const { connections, nodes } = useGraphStore.getState();
    const wires = [...connections.values()];
    return STRIPS.filter((strip) => wires.some((wire) => wire.targetNodeId === instrument && wire.targetPortId === strip
        && (wire.sourceNodeId === node ? wire.sourcePortId === strip : nodes.get(wire.sourceNodeId)?.data[CORE_KIND_KEY] === 'ctl.add'
            && wires.some((one) => one.targetNodeId === wire.sourceNodeId && one.sourceNodeId === node && one.sourcePortId === strip))));
}

export function attachCoreInk(session: CoreSession): () => void {
    const clock = noteClock(session);
    let countedFrom = 0;
    /** The inputs of the computer, as the engine numbers them. */
    let inputs: readonly MidiInput[] = [];
    let gone = false;
    const list = async () => {
        const now = await session.midiInputs();
        if (now && !gone) inputs = now;
    };
    /** The keyboards on the canvas a note came through: an input of the computer plays each `midi.in` that hears it. */
    const keyboards = (from: string, channel?: number): string[] => {
        const input = /^midi:(\d+)$/.exec(from);
        if (input) return nodesHearingInput(session.patch, inputs, Number(input[1]), channel);
        // By its id on the canvas, inside a group too.
        const node = useGraphStore.getState().nodes.get(from);
        return KEYBOARDS.has(String(node?.data[CORE_KIND_KEY])) ? [from] : [];
    };
    /** Whether nothing is wired to a keyboard. Asked of the patch: the key that brought a device is here before its card is. */
    const nowhere = (node: string): boolean => {
        const { holder, local } = splitStoreId(node);
        const reads = new Set(session.patch.wires.values());
        return holder === null && session.patch.nodes.has(local) && !NOTE_OUTPUTS.some((output) => reads.has(`${local}.${output}`));
    };
    const hear = (from: string, words: readonly string[]) => {
        const note = noteOf(words);
        if (!note) return;
        const at = clock.at(words);
        // A drum that is hit on its card is played as from the keys that play the kit, but the engine records only those keys.
        const hit = useGraphStore.getState().nodes.get(from)?.ports.some((port) => port.direction === 'input' && port.id === 'notes');
        for (const node of hit ? [playerOf(from)] : keyboards(from, note.channel)) {
            const { press, release, pedal, push } = useInk.getState();
            // The engine leaves the first channel unsaid.
            const channel = note.channel ?? 1;
            const drum = !hit && note.channel === DRUM_CHANNEL;
            if (!hit && note.what === 'on' && note.key !== undefined && (padHasJob(useGraphStore.getState(), node, note.key, channel) || padIsJoining(session))) continue;
            // Drums of their own are a performance of their own.
            const pads = drum && [...useGraphStore.getState().connections.values()].some((wire) => wire.sourceNodeId === node && wire.sourcePortId === PADS);
            if (note.what === 'on' && note.key !== undefined) {
                // With no cable to anything nobody heard it, so there is nothing to keep.
                if (!hit && nowhere(node)) continue;
                const place = inkPlace(at, countedFrom);
                const { key } = note;
                const played: Played[] = hit ? [{ instrument: from, hears: () => key }] : playedFrom(node, pads);
                if (played.length > 1 && !place.rolling && !place.inside) {
                    place.together = played.map(({ instrument }) => instrument);
                    place.room = roomOnAll(played.flatMap(({ track }) => track ?? []), place.tick);
                }
                const heard = (played.length ? played : [{ instrument: node, hears: () => key }]).flatMap(({ instrument, track, hears }) => {
                    const pitch = hears(key);
                    return pitch === undefined ? [] : [{ instrument, track, pitch, looped: goesIntoLoop(session, instrument) || undefined, strips: stripsHeard(node, instrument) }];
                });
                const taken = hit ? [] : takenBy(heard, place.tick);
                for (const { track, pitch } of taken) takenDown([track], pitch, place.tick, key);
                if (!taken.length && heard.length) press(node, key, Math.max(1, Math.round((note.velocity ?? 0.8) * 127)), at, place, heard, channel);
            } else if (note.what === 'off' && note.key !== undefined) {
                release(node, note.key, at, channel);
                takenUp(note.key, inkPlace(at, countedFrom).tick);
            } else if (note.what === 'all') letGo([node]);
            else if (note.what === 'cc' && note.controller === SUSTAIN) pedal(node, (note.amount ?? 0) >= 0.5, at);
            else if (note.what === 'bend' || (note.what === 'cc' && note.controller === MOD_WHEEL)) {
                const strip = note.what === 'bend' ? 'bend' : 'wheel';
                push(node, strip, note.amount ?? 0, at, [...new Set(playedFrom(node, pads).map(({ instrument }) => instrument))].filter((instrument) => stripsHeard(node, instrument).includes(strip)));
            }
        }
    };
    /** No key-up comes any more from what played these: their keys and pedals are up. */
    const letGo = (nodes: Iterable<string>) => {
        const at = performance.now();
        for (const node of nodes) {
            useInk.getState().pedal(node, false, at);
            useInk.getState().release(node, null, at);
        }
        takenUp(null, inkPlace(at, countedFrom).tick);
    };
    /** What undo takes out of the song is ink again, and what redo puts back is not. What is deleted by hand stays gone. */
    const follow = (entry: HistoryEntry | undefined, kept: boolean) => {
        const { phrases, setKept } = useInk.getState();
        if (!phrases.some((phrase) => phrase.made)) return;
        const written = notesWritten(entry);
        for (const { id, made } of phrases) if (made?.some((note) => written.has(note))) setKept(id, kept);
    };
    const offs = [
        clock.stop,
        session.on('noted', (line) => {
            const [, node, ...words] = line.split(/\s+/);
            if (node && !isTriedOut(node)) hear(node, words);
        }),
        session.on('played', (node, words) => hear(node, words.split(/\s+/))),
        session.on('status', (status) => {
            if (status === 'live') void list();
            else letGo(new Set(useInk.getState().phrases.map((phrase) => phrase.node)));
        }),
        session.on('midi', (how, name) => {
            const pulled = how === 'closed' ? inputNamed(inputs, name)?.n : undefined;
            if (pulled !== undefined) letGo(nodesHearingInput(session.patch, inputs, pulled));
            void list();
        }),
        useArrangementStore.subscribe((state, before) => {
            if (state.transportMotion === COUNTING_IN && before.transportMotion !== COUNTING_IN) countedFrom = performance.now();
        }),
        // Undo and redo move the cursor and make no entry.
        useHistoryStore.subscribe(({ cursor, entries }, before) => {
            if (cursor !== before.cursor && entries === before.entries) follow(entries[Math.min(cursor, before.cursor)], cursor > before.cursor);
        }),
    ];
    const key = openPatchKey();
    // Behind a door it is not known whose patch it is.
    const unfollow = [followSong(), followPlaying(), followHands(), followShow(), ...(key === 'door' ? [] : [followLeft(key)])];
    if (session.status === 'live') void list();
    return () => {
        gone = true;
        for (const off of [...unfollow, ...offs]) off();
        useInk.getState().clear();
    };
}
