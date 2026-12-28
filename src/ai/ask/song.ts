/**
 * The timeline for an agent: read as words, changed through the same
 * reversible verbs and operations as the person's own drags, one step of undo
 * an edit. What an edit adds gets its ids here.
 */

import { readyFor } from '../../song/recordNow';
import { ticksPerMsAt } from '../../song/tempoMap';
import type { CoreGraphBinding } from '../../core/coreGraph';
import { setKeysMode, useCoreKeys } from '../../core/coreKeys';
import { CORE_SONG_LACKS } from '../../core/coreSongNotes';
import { coreTrackParams, laneTrouble } from '../../core/coreAutomation';
import { whyNoTrack } from '../../core/coreSong';
import { songEditsSent } from '../../core/coreSongQueue';
import { firstTransport } from '../../core/coreTransport';
import { patchAfter } from '../../core/joins';
import { freeId } from '../../core/projection';
import { KEYS_KIND } from '../../core/keysModes';
import { sendLines, sendsOf } from '../../core/sends';
import { effectOf } from '../../core/passes';
import { recordedOf } from '../../core/recorded';
import type { CoreDoc, Kind } from '../../core/protocol';
import type { ChosenInSong } from '../../song/chosen';
import type { Arrangement } from '../../song/types';
import { useArrangementStore } from '../../store/arrangementStore';
import { songId } from '../../core/coreSongNotes';
import { nextLine } from '../../core/songGrid';
import { SHARED_HEIGHT } from '../../components/Arrangement/sending';
import { useHistoryStore } from '../../store/historyStore';
import { describeArrangement, isLargeArrangement } from '../../song/describe';
import { applyVerbs, type Verb } from '../../song/verbs';
import {
    copyNotes,
    addMarker,
    addSection,
    createClip,
    deleteClips,
    deleteTime,
    deleteRange,
    drawNotes,
    duplicateClips,
    eraseNotes,
    insertTime,
    moveClips,
    moveAutomationPoints,
    moveNotes,
    moveTime,
    nudge,
    quantizeNotes,
    resizeNotes,
    setAutomationPoints,
    setAutomationRange,
    setVelocity,
    splitAt,
    splitNotes,
    splitRange,
    slipClips,
    transposeNotes,
    trimClip,
    thinAutomation,
    type OpResult,
    type TimelineOp,
} from '../../song/ops';
import { useEditingContextStore, type GridUnit } from '../../store/editingContextStore';
import { copySelection, cutSelection, duplicateSelectedRange, paste } from '../../song/editingActions';
import { useClipboardStore } from '../../store/clipboardStore';
import { useTrackLaneViewStore } from '../../store/trackLaneViewStore';
import { bringIn } from '../../song/bringIn';
import { partsOf } from '../../song/sections';
import { goTo, sectionNamed, stayHere, staying } from '../../song/goTo';
import { playSong } from '../../song/playInk';
import { barOf, barToTick, meterAt, timebase } from '../../song/time';
import { meanTempo } from '../../song/tempoSet';
import { byWhen, planMusic, type MusicOp, type PlannedMusic, type Players } from './music';
import type { Found } from './runTool';

/** Fill any missing stable id on a verb's ADDED entity (and nested notes), so the
 *  reversible inverse can address exactly what this edit created. */
function withMintedIds(verb: Verb, mint: (prefix: string) => string): Verb {
    const midiSourceId = () => mint('src:midi:m').replace(/m-(\d+)$/, 'm$1');
    const sourceWithIds = <T extends Extract<Verb, { kind: 'addSource' }>['source']>(source: T): T => {
        if (source.kind === 'audio') return { ...source, id: `src:audio:${source.assetId.toLowerCase()}` };
        return {
            ...source,
            id: source.id || midiSourceId(),
            notes: source.notes.map((note) => note.id ? note : { ...note, id: mint('note') }),
        } as T;
    };
    const clipWithId = <T extends Extract<Verb, { kind: 'addClip' }>['clip']>(clip: T): T =>
        (clip.id ? clip : { ...clip, id: mint('clip') }) as T;
    switch (verb.kind) {
        case 'addTrack':
            return { ...verb, track: { ...verb.track, id: verb.track.id || mint('track'), clips: verb.track.clips ?? [] } };
        case 'addSource':
            return { ...verb, source: sourceWithIds(verb.source) };
        case 'addClip':
            return { ...verb, clip: clipWithId(verb.clip) };
        case 'splitClip':
            return { ...verb, left: clipWithId(verb.left), right: clipWithId(verb.right) };
        case 'duplicateClip':
            return { ...verb, clip: clipWithId(verb.clip), source: verb.source ? sourceWithIds(verb.source) : undefined };
        case 'stretchClip':
            return { ...verb, newSource: sourceWithIds(verb.newSource), newClip: clipWithId(verb.newClip) };
        case 'bounceClips':
            return { ...verb, newSource: sourceWithIds(verb.newSource), newClip: clipWithId(verb.newClip) };
        case 'addNote':
            return verb.note.id ? verb : { ...verb, note: { ...verb.note, id: mint('note') } };
        case 'addLocation':
            return verb.location.id ? verb : { ...verb, location: { ...verb.location, id: mint('location') } };
        case 'addAutomationLane':
            return verb.lane.id ? verb : { ...verb, lane: { ...verb.lane, id: mint('lane') } };
        default:
            return verb;
    }
}

const EMPTY_SONG: Arrangement = { name: 'Untitled song', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] }, tracks: [] };

/** How an agent names what a lane moves, said with every read of the song. */
const LANE_HINT = 'A lane moves its track\'s gain (ref "<track ref>:output:gain", value in dB) or pan (ref "<track ref>:output:pan", -1..1), or one number input of a node, a recorded instrument or a group too: ref "<node>.<port>" with param 0. Play sets the value on the first frame of each block, over the value set by hand; Off gives the input back. A wired input is not moved, the wire wins; one a knob or fader of a device is wired to is, while no hand turns it.';

export interface ReadSongArgs {
    /** Track ids, refs, or names (comma-separated string or array) to inspect in detail. */
    tracks?: string | string[];
    /** First 1-based bar to include. */
    from?: number;
    /** Last 1-based bar to include. */
    to?: number;
    /** Compact one-line-per-track summary (auto-enabled on huge songs when no filter is given). */
    summary?: boolean;
    /** 1-based page number over matching tracks. */
    page?: number;
}

/** The song in words, with the ids and ticks an edit needs. */
export function readSong(args: ReadSongArgs = {}): Found {
    const arr = useArrangementStore.getState().arrangement;
    if (!arr) return { ok: true, summary: 'No song is open on the timeline yet.' };
    const editing = useEditingContextStore.getState();
    const clipboard = useClipboardStore.getState().summary();
    const ticksPerBar = timebase(arr).ticksPerBar;
    const record = useArrangementStore.getState();
    const recordingState = `Recording: ${record.isRecording ? 'RECORDING' : 'stopped'}; armed [${record.armedTrackIds.join(', ') || 'none'}]; click ${record.clickEnabled ? 'on' : 'off'}; loop ${record.loopEnabled ? 'on' : 'off, so the song goes past its end'}; count-in ${record.countInBars} bar(s); punch ${record.punchEnabled ? 'on' : 'off'}.`;
    const tracks = Array.isArray(args.tracks)
        ? args.tracks.map(String).map((s) => s.trim()).filter(Boolean)
        : typeof args.tracks === 'string'
            ? args.tracks.split(',').map((s) => s.trim()).filter(Boolean)
            : undefined;
    const fromBar = typeof args.from === 'number' && Number.isFinite(args.from) ? args.from : undefined;
    const toBar = typeof args.to === 'number' && Number.isFinite(args.to) ? args.to : undefined;
    const page = typeof args.page === 'number' && Number.isFinite(args.page) ? args.page : undefined;
    const hasFilter = Boolean(tracks?.length || fromBar !== undefined || toBar !== undefined);
    const summary = args.summary !== undefined ? args.summary : !hasFilter && isLargeArrangement(arr);
    return {
        ok: true,
        summary: `${describeArrangement(arr, { tracks, fromBar, toBar, summary, page })}\n${recordingState}`,
        data: {
            selection: editing.viewports.arrangement.selection, grid: editing.gridUnit, editMode: editing.editMode, clipboard: { ...clipboard, durationBars: clipboard.durationTick / ticksPerBar }, lastQueuedEditResult: record.lastQueuedEditResult,
            notOnTheCore: CORE_SONG_LACKS,
            automation: LANE_HINT,
        },
    };
}

/** What the step is called that changes the song by verbs. */
export const EDIT_SONG = 'Edit the song';

/**
 * Change the song by `verbs`, then by `ops`, as one step. A page with no song yet starts an
 * empty one for it, as the timeline's own "add a track" does.
 */
export function editSong(binding: CoreGraphBinding, args: { verbs?: Verb[]; ops?: TimelineOp[] }): Found {
    const verbs = args.verbs ?? [];
    const ops = args.ops ?? [];
    if (!verbs.length && !ops.length) return { ok: false, summary: 'edit_song: there are no verbs and no ops in it.' };
    return inSong(binding, EDIT_SONG, () => apply(verbs, ops));
}

/** Why the music of an edit cannot be written on the patch `after` it, or null. */
export function whyNoMusic(ops: readonly MusicOp[], after: CoreDoc, kinds: ReadonlyMap<string, Kind>, chosen?: ChosenInSong): string | null {
    let n = 0;
    const { arrangement, isPlaying, songAt } = useArrangementStore.getState();
    let now = arrangement ?? EMPTY_SONG;
    let calledOff = false;
    const done: { place: number; verbs: Verb[] }[] = [];
    for (const { when, ops: some } of byWhen(ops)) {
        if (when === 'off' && some.length) return 'nothing can be written right below `at off`, which calls off all that waits: write it above, or below another `at`';
        if (when === 'off') {
            calledOff = true;
            continue;
        }
        const place = when === null ? -1 : placeOf(now, when);
        if (typeof place === 'string') return place;
        // The song as it is there: with what waits before it, and what this edit does until then. A track is there at once.
        const waits = isPlaying && place >= 0;
        const there = (waits && !calledOff && songAt(place)) || (arrangement ?? EMPTY_SONG);
        const before = done.flatMap((one) => (!isPlaying || one.place <= place ? one.verbs : one.verbs.filter(({ kind }) => kind === 'addTrack')));
        const plan = planMusic(applyVerbs(there, before).next, some, playersOf(after, kinds, chosen), (prefix) => `${prefix}-planned-${++n}`, when !== null);
        if ('refused' in plan) return plan.refused;
        done.push({ place, verbs: plan.verbs });
        if (!waits) now = plan.after;
    }
    return null;
}

/** The tick of a place that a line `at` names, or why there is none. */
function placeOf(song: Arrangement, when: number | string): number | string {
    const { isPlaying, loopEnabled, currentTick } = useArrangementStore.getState();
    const [tb, at] = [timebase(song), currentTick()];
    const next = nextLine(at, tb, partsOf(song, loopEnabled), true);
    if (when === 'next') return next;
    const id = typeof when === 'string' ? sectionNamed(when, song) : undefined;
    const tick = typeof when === 'number' ? barToTick(tb, when) : song.locations?.find((one) => one.id === id && id !== undefined)?.startTick;
    if (tick === undefined) return `there is no section ${when} to wait for: say a bar, at 17, or at next for the next one`;
    // It is there already, or comes round to it again: the next line is as near as it gets.
    return isPlaying && tick <= at ? next : tick;
}

const playersOf = (patch: CoreDoc, kinds: ReadonlyMap<string, Kind>, chosen?: ChosenInSong): Players => ({
    chosen, kindOf: (node) => patch.nodes.get(node)?.kind,
    reach: (node) => {
        const at = patch.nodes.get(node);
        const known = recordedOf(at?.kind);
        // A wire can move how far it is transposed.
        if (!at || !known || patch.wires.has(`${node}.transpose`)) return undefined;
        const by = Number(at.sets.get('transpose') ?? 0);
        return { name: known.name.toLowerCase(), low: Math.max(0, known.keys[0] - by), high: Math.min(127, known.keys[1] - by) };
    },
    whyNot: (node) => whyNoTrack(patch, node, kinds), instruments: () => [...patch.nodes.keys()].filter((node) => !whyNoTrack(patch, node, kinds)), taken: (id) => patch.nodes.has(id),
    whyNoLane: (node, port, values) => whyNoLane(patch, kinds, node, port, values),
    shared: (kind, sets) => sharedVoice(kinds, kind, sets),
    reaches: (track, node) => track.ref === node || coreTrackParams(patch, kinds, track).some(({ ref }) => ref.startsWith(`${node}.`)),
});

/** An effect that tracks share, all of it wet: the dry sound is heard on its own track. */
function sharedVoice(kinds: ReadonlyMap<string, Kind>, name: string, sets: readonly [string, string][]): { voice: string } | { refused: string } {
    const kind = kinds.get(name);
    if (!kind || !effectOf(kind)) return { refused: `${name} is ${kind ? 'no effect' : 'no kind there is'}: what tracks share takes a sound and gives one, like audio.reverb or audio.delay` };
    for (const [input, value] of sets) {
        const port = kind.in.find((one) => one.name === input && one.flow === 'value');
        if (!port) return { refused: `${name} has no input ${input}; it has ${kind.in.filter(({ flow }) => flow === 'value').map((one) => one.name).join(', ')}` };
        if (port.type === 'number' && !(Number(value) >= (port.min ?? -Infinity) && Number(value) <= (port.max ?? Infinity))) return { refused: `${name}.${input} goes from ${port.min} to ${port.max}` };
    }
    const wet = kind.in.some((input) => input.name === 'mix') && !sets.some(([input]) => input === 'mix') ? [['mix', '1'] as const] : [];
    return { voice: [name, ...[...wet, ...sets].map((pair) => pair.join('='))].join(' ') };
}

function whyNoLane(patch: CoreDoc, kinds: ReadonlyMap<string, Kind>, node: string, port: string, values: readonly number[]): string | null {
    const ref = `${node}.${port}`;
    const kind = kinds.get(patch.nodes.get(node)?.kind ?? '');
    if (node.includes('/')) return `${ref} is inside a group, and the song moves what is outside: give the group an input that leads there, and move that`;
    if (!kind) return `there is no node ${node} to move over time`;
    const input = kind.in.find(({ name }) => name === port);
    const numbers = kind.in.filter(({ flow, type }) => flow === 'value' && type === 'number').map(({ name }) => name);
    if (!input || !numbers.includes(port)) return `${ref} is no number the song can move; of ${node} it moves ${numbers.join(', ') || 'none'}`;
    const [least, most] = [input.min ?? -Infinity, input.max ?? Infinity];
    if (values.some((value) => value < least || value > most)) return `${ref} goes from ${least} to ${most}`;
    const why = laneTrouble(patch, kinds, ref);
    return why && (patch.wires.has(ref) ? `${ref} has a wire, which wins over the timeline: unwire it first` : `${ref}: ${why}`);
}

/** Change the song by the lines of `music.ts`, each part of them at once or once the song gets to its place. Done when the engine has it all. */
export async function writeMusic(binding: CoreGraphBinding, ops: readonly MusicOp[], label: string, chosen?: ChosenInSong): Promise<Found & { tracks?: ReadonlyMap<string, string> }> {
    const groups = byWhen(ops);
    const { patch, kinds } = binding.model();
    const why = groups.length > 1 && whyNoMusic(ops, patch, kinds, chosen);
    if (why) return { ok: false, summary: why };
    // While the song stands there is nothing to wait for.
    if (groups.length > 1 && !useArrangementStore.getState().isPlaying) {
        if (groups.some(({ when }) => when === 'off')) await callOff();
        const written = await writeNow(binding, groups.flatMap(({ ops: some }) => some), label, chosen);
        return written.ok ? { ...written, summary: `${written.summary} The song stands, so all of it is so already.`.trim() } : written;
    }
    const [{ ops: first }, ...later] = groups as [typeof groups[number], ...typeof groups];
    let written = first.length || !later.length ? await writeNow(binding, first, label, chosen) : { ok: true, summary: '' } as Found & { tracks?: ReadonlyMap<string, string> };
    for (const { when, ops: some } of later) {
        if (!written.ok) break;
        const next = when === 'off' ? await callOff() : await writeAt(binding, when!, some, label, chosen);
        written = { ok: next.ok, summary: [written.summary, next.summary].filter(Boolean).join(' '), tracks: new Map([...(written.tracks ?? []), ...(next.tracks ?? [])]) };
    }
    return written;
}

async function callOff(): Promise<Found & { tracks?: ReadonlyMap<string, string> }> {
    const refused = await useArrangementStore.getState().later(0, null);
    return refused.length ? { ok: false, summary: refused.join('; ') } : { ok: true, summary: 'Nothing waits any more.' };
}

/** Have the engine change the music when the song gets to a place. The tracks it makes are there at once, with nothing on them yet. */
async function writeAt(binding: CoreGraphBinding, when: number | string, ops: readonly MusicOp[], label: string, chosen?: ChosenInSong): Promise<Found & { tracks?: ReadonlyMap<string, string> }> {
    const store = useArrangementStore.getState();
    const { patch, kinds } = binding.model();
    const place = placeOf(store.arrangement ?? EMPTY_SONG, when);
    if (typeof place === 'string') return { ok: false, summary: place };
    const plan = planMusic(store.songAt(place) ?? EMPTY_SONG, ops, playersOf(patch, kinds, chosen), store.mintId, true);
    if ('refused' in plan) return { ok: false, summary: plan.refused };
    const isTrack = (verb: Verb) => verb.kind === 'addTrack';
    const tracks = plan.verbs.filter(isTrack);
    if (tracks.length) {
        const made = inSong(binding, label, () => { store.apply(tracks); return { ok: true, summary: '' }; });
        const refused = made.ok ? await songEditsSent() : [made.summary];
        if (refused.length) return { ok: false, summary: refused.join('; ') };
    }
    const refused = await store.later(place, plan.verbs.filter((verb) => !isTrack(verb)));
    const { arrangement } = useArrangementStore.getState();
    return refused.length
        ? { ok: false, summary: `it cannot wait for that: ${refused.join('; ')}` }
        : { ok: true, summary: [...plan.said, `That comes at bar ${barOf(timebase(arrangement!), place)}.`].join(' '), tracks: plan.tracks };
}

/** Until the song gets to a place, or stands, or for as long as `most`; and what is so there. */
export async function waitUntil(at: string, most: number): Promise<Found> {
    const song = useArrangementStore.getState;
    const { arrangement, isPlaying } = song();
    if (!arrangement || !isPlaying) return { ok: false, summary: 'The song stands, so there is nothing to wait for.' };
    const place = placeOf(arrangement, /^[1-9]\d*(\.1)?$/.test(at) ? parseInt(at, 10) : at);
    if (typeof place === 'string') return { ok: false, summary: place };
    const until = performance.now() + most;
    let [before, looked, there] = [song().currentTick(), performance.now(), false];
    while (!there && song().isPlaying && performance.now() < until) {
        await new Promise((later) => setTimeout(later, 50));
        const [now, at] = [song().currentTick(), performance.now()];
        // Gone back since the last look, as a loop does: it played on to where it turned, and from where it began again.
        const most = 2 * (at - looked) * ticksPerMsAt(arrangement, now);
        const loop = song().loopEnabled ? song().arrangement?.locations?.find(({ kind }) => kind === 'loop') : undefined;
        const [from, to] = [loop?.startTick ?? 0, loop?.endTick ?? Infinity];
        there = before <= now ? before < place && place <= now : (before < place && place <= to && place - before <= most) || (from <= place && place <= now && now - place <= most);
        [before, looked] = [now, at];
    }
    const { arrangement: here, isPlaying: goesOn } = song();
    const tb = timebase(here ?? arrangement);
    const bar = barOf(tb, before);
    const where = `bar ${bar}, beat ${Math.floor((before - barToTick(tb, bar)) / meterAt(tb, before).ticksPerBeat) + 1}`;
    const how = there ? `It is there: ${where}.` : goesOn ? `Not there yet: ${where}. Wait again if you still want to.` : `They stopped the song in ${where}.`;
    return { ok: true, summary: [how, printWaits()].filter(Boolean).join('\n') };
}

/** What waits for its place in the song, for an agent. */
export function printWaits(): string {
    const { arrangement, comesIn } = useArrangementStore.getState();
    if (!arrangement) return '';
    const how = { true: 'comes in', false: 'goes out', anew: 'plays what was written for it' };
    return comesIn.map(({ atTick, tracks }) => `# at bar ${barOf(timebase(arrangement), atTick)}: ${Object.entries(tracks).map(([id, one]) => `${songId(id)} ${how[`${one}`]}`).join(', ')}`).join('\n');
}

/** Change the song by those lines: all of them, or none. Done when the engine has it. */
async function writeNow(binding: CoreGraphBinding, ops: readonly MusicOp[], label: string, chosen?: ChosenInSong): Promise<Found & { tracks?: ReadonlyMap<string, string> }> {
    const { patch, kinds } = binding.model();
    const store = useArrangementStore.getState();
    let plan: ReturnType<typeof planMusic> = { refused: '' };
    const written = inSong(binding, label, () => {
        plan = planMusic(useArrangementStore.getState().arrangement!, ops, playersOf(patch, kinds, chosen), store.mintId);
        if ('refused' in plan) return { ok: false, summary: plan.refused };
        const queued = plan.verbs.length > 0 && store.apply(plan.verbs).status === 'queued';
        const view = useTrackLaneViewStore.getState();
        // One that goes only once they let go stays in view until then.
        if (!queued) for (const [track, lane] of Object.entries(view.automationLaneByTrack)) if (plan.gone.includes(lane)) view.showAutomationLane(track, null);
        for (const [track, lane] of plan.lanes) view.showAutomationLane(track, lane);
        for (const verb of plan.verbs) if (verb.kind === 'addTrack' && verb.track.shared) view.setLaneHeight(verb.track.id!, SHARED_HEIGHT);
        if (plan.loop !== undefined) store.setLoopEnabled(plan.loop);
        return { ok: true, summary: [queued ? 'The music comes once they let go of what they are dragging.' : '', ...plan.said].filter(Boolean).join(' ') };
    });
    if (!written.ok || 'refused' in plan) return written;
    // Asked for, it is the song's, also where the song went at that already.
    if (ops.some(({ op }) => op === 'tempo')) meanTempo();
    const { then, brings, click, keys, sends, moves } = plan as PlannedMusic;
    if (then && 'play' in then) {
        if (then.play && then.from !== undefined) store.seek(then.from);
        if (then.play) playSong();
        else store.stop();
    }
    let when = '';
    if (then && 'stay' in then && !staying()) stayHere();
    if (then && 'go' in then) {
        const id = sectionNamed(then.go);
        const at = id ? goTo(id, then.now) : null;
        const { arrangement, isPlaying } = useArrangementStore.getState();
        if (at !== null && isPlaying) when = `It goes there at bar ${barOf(timebase(arrangement!), at)}.`;
    }
    let refused: string[] = [];
    for (const { trackIds, heard } of brings ?? []) {
        const { atTick: at, refused: why } = bringIn(trackIds, heard);
        refused.push(...await why);
        if (at !== null) when = `${when} That comes at bar ${barOf(timebase(useArrangementStore.getState().arrangement!), at)}.`.trim();
    }
    // The next edit, and the next look, find the tracks in the patch; so do the click and the record.
    if (!refused.length) refused = await songEditsSent();
    if (!refused.length && (sends.length || moves.length)) refused = await writeSends(binding, sends, moves, label);
    if (!refused.length && click !== undefined) store.setClick(click);
    if (!refused.length && keys && !(await switchKeys(keys))) refused = [`there is no keyboard to switch on: add one, node keys ${KEYS_KIND}`];
    if (!refused.length && then && 'record' in then) {
        const armed = store.armTrack(then.record, true);
        refused = armed.ok ? await songEditsSent() : [armed.message ?? 'the track could not be armed'];
        if (!refused.length) {
            store.setCountIn(then.countIn);
            if (then.from !== undefined) store.seek(then.from);
            if (then.ready) readyFor(then.record);
            else await store.record();
            const { recordError } = useArrangementStore.getState();
            if (recordError) refused = [recordError];
        }
    }
    return refused.length ? { ok: false, summary: `the engine did not take all of it: ${refused.join('; ')}` } : { ...written, summary: [written.summary, when].filter(Boolean).join(' '), tracks: (plan as PlannedMusic).tracks };
}

/** The keys of the computer play a keyboard, or are shortcuts again. One that came with this edit has its number in a moment. */
async function switchKeys({ on, node }: NonNullable<PlannedMusic['keys']>): Promise<boolean> {
    const number = () => { const { modes } = useCoreKeys.getState(); return node === undefined ? [...modes.values()][0] : modes.get(node); };
    for (let tries = 20; on && tries && number() === undefined; tries--) await new Promise((later) => setTimeout(later, 50));
    const mode = on ? number() : 1;
    if (mode !== undefined) setKeysMode(mode);
    return mode !== undefined;
}

/** Let as much of each track go to the effect it shares as was said, and the song move what it is to move. What was refused. */
async function writeSends(binding: CoreGraphBinding, sends: PlannedMusic['sends'], moves: PlannedMusic['moves'], label: string): Promise<string[]> {
    const lost: string[] = [];
    // What moves over time needs its send, whatever it begins at.
    const all = [...sends, ...moves.flatMap(({ from, to, line }) => (line.points.length ? [{ from, to, amount: Math.max(...line.points.map(({ value }) => value), 0.01), first: true }] : []))];
    const answer = await binding.applyEdit((model, claimed) => {
        let { patch } = model;
        lost.length = 0;
        return all.flatMap(({ from, to, amount, ...more }) => {
            if ('first' in more && sendsOf(patch).get(to)?.has(from)) return [];
            const lines = sendLines({ patch, kinds: model.kinds }, from, to, amount, (base, now) => freeId({ ...model, patch: now }, base, claimed));
            if (!lines.length && amount > 0 && !sendsOf(patch).get(to)?.has(from)) lost.push(`${from} cannot go there: it makes no sound of its own, or it would come round to itself`);
            patch = patchAfter(patch, lines);
            return lines;
        });
    }, label, { quiet: true });
    if (!answer.ok && answer.reasons.length) return answer.reasons;
    if (lost.length || !moves.length) return lost;
    const there = sendsOf(binding.model().patch);
    const lines = moves.flatMap(({ from, to, line }) => (there.get(to)?.get(from) ?? []).map(({ node }) => ({ ...line, node, port: 'amount' })));
    const moved = await writeMusic(binding, lines, label);
    return moved.ok ? [] : [moved.summary];
}

/** Do something to the song as one step of the person's undo, on a new song when there is none. */
function inSong(binding: CoreGraphBinding, label: string, edit: () => Found): Found {
    const starting = !useArrangementStore.getState().arrangement;
    // Inside a step someone else holds open, the song joins that step instead.
    const ownStep = !useHistoryStore.getState().open;
    if (ownStep) useHistoryStore.getState().begin(label, 'arrangement');
    if (starting) {
        // At the transport's tempo: a song at another would move the transport.
        const transport = firstTransport(binding.session.patch);
        const bpm = Number(transport ? binding.session.patch.nodes.get(transport)?.sets.get('bpm') : undefined);
        // The person's history stays: the new song and the edit are one step of it, which Ctrl+Z takes back whole.
        useArrangementStore.getState().setArrangement({ ...EMPTY_SONG, tempoBpm: Number.isFinite(bpm) && bpm > 0 ? bpm : EMPTY_SONG.tempoBpm }, { history: 'record' });
    }
    let result: Found | null = null;
    try {
        result = edit();
        return result;
    } finally {
        // An edit that did not apply takes the new song away again.
        if (ownStep) {
            if (result?.ok) useHistoryStore.getState().commit();
            else useHistoryStore.getState().abort();
        }
    }
}

/** What went wrong in words: a step of the wrong shape breaks in the middle of the song's own code. */
function whyNot(error: unknown): string {
    if (error instanceof TypeError) return 'a step lacks something it needs, or has it under another name; notes, tracks, tempo and loops are written with `edit`';
    return error instanceof Error ? error.message : String(error);
}

function apply(asked: readonly Verb[], ops: readonly TimelineOp[]): Found {
    const store = useArrangementStore.getState();
    const arrangement = store.arrangement;
    if (!arrangement) return { ok: false, summary: 'No song is open on the timeline to edit.' };
    const verbs: Verb[] = [];
    let projected = arrangement;
    let selectedClipIds: string[] | undefined;
    let selectedNoteIds: string[] | undefined;
    let application: { status: string };
    try {
        verbs.push(...asked.map((verb) => withMintedIds(verb, store.mintId)));
        // Verbs alone go to the song as they are: what they are about may be under the person's hand, and come back.
        if (ops.length) projected = applyVerbs(projected, verbs).next;
        for (const operation of ops) {
            let result: OpResult = { verbs: [] };
            switch (operation.op) {
                case 'createClip': result = createClip(projected, operation.trackId, operation.startTick, operation.lengthTick, store.mintId, operation.name); break;
                case 'addMarker': result = addMarker(projected, operation.atTick, store.mintId, operation.name); break;
                case 'addSection': result = addSection(projected, operation.fromTick, operation.toTick, store.mintId, operation.name); break;
                case 'moveClips': result = moveClips(projected, operation.clipIds, operation.deltaTick, operation); break;
                case 'trimClip': result = trimClip(projected, operation.clipIds, operation.edge, operation.atTick); break;
                case 'splitAt': result = splitAt(projected, operation.clipIds, operation.atTick, store.mintId); break;
                case 'duplicateClips': result = duplicateClips(projected, operation.clipIds, operation.deltaTick, store.mintId); break;
                case 'deleteClips': result = deleteClips(projected, operation.clipIds, operation.ripple); break;
                case 'nudge': result = nudge(projected, operation.clipIds, operation.amount, operation.direction); break;
                case 'deleteTime': result = deleteTime(projected, operation.fromTick, operation.toTick, operation.trackIds); break;
                case 'insertTime': result = insertTime(projected, operation.atTick, operation.durationTick, operation.trackIds); break;
                case 'moveTime': result = moveTime(projected, operation.fromTick, operation.toTick, operation.atTick, operation.copy, operation.trackIds); break;
                case 'deleteRange': result = deleteRange(projected, operation.fromTick, operation.toTick, operation.trackIds, store.mintId); break;
                case 'slipClip': result = slipClips(projected, operation.clipIds, operation.deltaTick); break;
                case 'splitRange': result = splitRange(projected, operation.fromTick, operation.toTick, operation.trackIds, store.mintId); break;
                case 'selectRange': {
                    const context = useEditingContextStore.getState();
                    context.beginSelectionOp('arrangement');
                    context.setSelection('arrangement', { timeRange: { fromTick: operation.fromTick, toTick: operation.toTick, trackIds: operation.trackIds } });
                    context.commitSelectionOp('arrangement');
                    continue;
                }
                case 'copySelection': copySelection(); continue;
                case 'cutSelection': cutSelection(); continue;
                case 'paste': paste({ atTick: operation.atTick, times: operation.times, toTrackIds: operation.toTrackIds }); continue;
                case 'pasteRepeat': paste({ times: operation.times }); continue;
                case 'duplicateRange': {
                    useEditingContextStore.getState().setSelection('arrangement', { timeRange: { fromTick: operation.fromTick, toTick: operation.toTick, trackIds: operation.trackIds } });
                    duplicateSelectedRange();
                    continue;
                }
                case 'setGrid': useEditingContextStore.getState().setGridUnit(operation.grid as GridUnit); continue;
                case 'drawNote': result = drawNotes(projected, operation.clipId, [operation.note], store.mintId, operation.overlap); break;
                case 'moveNotes': result = moveNotes(projected, operation.noteIds, operation.deltaTick, operation.deltaPitch); break;
                case 'copyNotes': result = copyNotes(projected, operation.noteIds, operation.deltaTick ?? 0, operation.deltaPitch ?? 0, store.mintId); break;
                case 'resizeNotes': result = resizeNotes(projected, operation.noteIds, operation.edge, operation); break;
                case 'eraseNotes': result = eraseNotes(projected, operation); break;
                case 'splitNotes': result = splitNotes(projected, operation.noteIds, operation.atTick, store.mintId, operation.minLengthTick); break;
                case 'setVelocity': result = setVelocity(projected, operation.noteIds, operation); break;
                case 'transposeNotes': result = transposeNotes(projected, operation.noteIds, operation.semitones); break;
                case 'quantizeNotes': result = quantizeNotes(projected, operation.targets, { ...operation, startGrid: operation.grid }); break;
                case 'setAutomationPoints': result = setAutomationPoints(projected, operation.laneId, operation.points); break;
                case 'moveAutomationPoints': result = moveAutomationPoints(projected, operation.laneId, operation.ticks, operation.deltaTick, operation.deltaValue, operation.push); break;
                case 'setAutomationRange': result = setAutomationRange(projected, operation.laneId, operation.fromTick, operation.toTick, operation.points, operation.factor); break;
                case 'thinAutomation': result = thinAutomation(projected, operation.laneId, operation.factor); break;
                case 'setTrackGain': result = { verbs: [{ kind: 'setTrackGain', trackId: operation.trackId, gainDb: operation.gainDb }] }; break;
                case 'setTrackPan': result = { verbs: [{ kind: 'setTrackPan', trackId: operation.trackId, pan: operation.pan }] }; break;
                case 'addAutomationPoint': result = setAutomationPoints(projected, operation.laneId, [operation.point]); break;
                case 'addAutomationPoints': result = setAutomationPoints(projected, operation.laneId, operation.points); break;
                case 'setLaneState': result = { verbs: [{ kind: 'setAutomationLaneState', laneId: operation.laneId, state: operation.state }] }; break;
                case 'armTrack': {
                    const armed = store.armTrack(operation.trackId, operation.armed);
                    if (!armed.ok) throw new Error(armed.message ?? 'track could not be armed');
                    continue;
                }
                case 'setClick': store.setClick(operation.on); continue;
                case 'setCountIn': store.setCountIn(operation.bars); continue;
                case 'record': {
                    if ((operation.action === 'start') !== store.isRecording) void store.record();
                    continue;
                }
            }
            if (result.rejected) throw new Error(result.rejected);
            projected = applyVerbs(projected, result.verbs).next;
            verbs.push(...result.verbs);
            selectedClipIds = result.selectedClipIds ?? selectedClipIds;
            selectedNoteIds = result.selectedNoteIds ?? selectedNoteIds;
        }
        // One entry of the history, all or nothing: what is wrong throws before anything is changed.
        application = verbs.length ? store.apply(verbs) : { status: 'applied' };
    } catch (error) {
        return { ok: false, summary: `edit_song failed: ${whyNot(error)}` };
    }
    if (selectedClipIds) useEditingContextStore.getState().setSelection('arrangement', { clipIds: selectedClipIds });
    if (selectedNoteIds) useEditingContextStore.getState().setSelection('arrangement', { noteIds: selectedNoteIds });
    if (application.status === 'queued') {
        return {
            ok: true,
            summary: `Queued ${asked.length + ops.length} timeline edit(s); they will land when the person lets go of what they are dragging.`,
        };
    }
    return { ok: true, summary: `Applied ${asked.length + ops.length} timeline edit(s).` };
}
