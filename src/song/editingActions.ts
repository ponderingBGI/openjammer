import { loopTempo, useArrangementStore } from '../store/arrangementStore';
import { useClipboardStore, captureCutBuffer, pasteOffset } from '../store/clipboardStore';
import { gridAt, useEditingContextStore, type TimeRangeSelection } from '../store/editingContextStore';
import { useHistoryStore, type HistoryEntry } from '../store/historyStore';
import { useTrackLaneViewStore } from '../store/trackLaneViewStore';
import { removeTracks } from './groups';
import { closeLoop } from './loopInk';
import { again, carried, lanesDown, movedBy, silenced, type Stretch } from './stretch';
import { addSection, deleteRange, deleteTime, duplicateClips, insertTime, moveTime, nudge, pasteCutBuffer, songTracks, splitAt, splitRange } from './ops';
import { sectionSpans } from './sections';
import { keepHeard, picksOf, stepTake, takeHeard, takesIn } from './takes';
import { buildTempoMap, sampleToTick } from './tempoMap';
import { arrangementLengthTicks, barsOn, meterAt, timebase } from './time';
import type { Arrangement, ArrangementClip, ArrangementTrack, AudioSource } from './types';
import { applyVerbs, type Verb } from './verbs';

export function copySelection(cut = false): boolean {
    const store = useArrangementStore.getState();
    if (!store.arrangement) return false;
    const editing = useEditingContextStore.getState();
    const { selection } = editing.viewports.arrangement;
    const buffer = captureCutBuffer(store.arrangement, selection, editing.enteredClipId ?? selection.clipIds[0]);
    if (!buffer) return false;
    useClipboardStore.getState().setBuffer(buffer, { playhead: store.playOriginTick, stays: !cut });
    // Until another lane is pressed it goes back to the one it is from.
    useEditingContextStore.setState({ enteredTrackId: null });
    return true;
}

function removalVerbs(): Verb[] {
    const store = useArrangementStore.getState();
    const arrangement = store.arrangement;
    if (!arrangement) return [];
    const editing = useEditingContextStore.getState();
    const selection = editing.viewports.arrangement.selection;
    if (selection.timeRange) return deleteRange(arrangement, selection.timeRange.fromTick, selection.timeRange.toTick, selection.timeRange.trackIds, store.mintId).verbs;
    const verbs: Verb[] = selection.clipIds.map((clipId) => ({ kind: 'removeClip', clipId }));
    verbs.push(...selection.noteIds.map((noteId) => ({ kind: 'removeNote', noteId } as const)));
    for (const track of arrangement.tracks) for (const lane of track.automation ?? []) if (lane.id) for (const point of lane.points) {
        if (selection.automationPointIds.some((id) => id === `${lane.id}:${point.tick}` || id === `${lane.id}@${point.tick}` || id === `${lane.id}/${point.tick}`)) verbs.push({ kind: 'removeAutomationPoint', laneId: lane.id, tick: point.tick });
    }
    // Tracks stay chosen beside what is pasted into them: they go only when nothing else is in the hand.
    return verbs.length ? verbs : removeTracks(arrangement, chosenTracks().map((track) => track.id ?? track.ref));
}

export function cutSelection(): boolean {
    if (!copySelection(true)) return false;
    const verbs = removalVerbs();
    if (!verbs.length) return false;
    useArrangementStore.getState().apply(verbs);
    useEditingContextStore.getState().clearSelection('arrangement');
    useEditingContextStore.getState().beginSelectionOpHistory('arrangement');
    return true;
}

/** Delete is intentionally clipboard-preserving (BC-27). */
export function deleteSelection(): boolean {
    const verbs = removalVerbs();
    if (!verbs.length) return false;
    useArrangementStore.getState().apply(verbs);
    useEditingContextStore.getState().clearSelection('arrangement');
    useEditingContextStore.getState().beginSelectionOpHistory('arrangement');
    return true;
}

/** Everything: a stretch of time first goes through all tracks, and only then, or without one, it is every clip. */
export function chooseAll(): boolean {
    const { arrangement } = useArrangementStore.getState();
    const { viewports, setSelection } = useEditingContextStore.getState();
    const { timeRange } = viewports.arrangement.selection;
    if (!arrangement) return true;
    const trackIds = arrangement.tracks.map((track) => track.id ?? track.ref);
    if (timeRange && trackIds.some((id) => !timeRange.trackIds.includes(id))) setSelection('arrangement', { timeRange: { ...timeRange, trackIds } });
    else setSelection('arrangement', { clipIds: arrangement.tracks.flatMap((track) => track.clips.flatMap((clip) => clip.id ?? [])) });
    return true;
}

/** The tracks a paste goes to: the chosen ones, one after the other, or all from where one is or where it was taken, `spaced` as it lay there. */
function resolveTargetTracks(): { targetTrackIds: string[]; spaced?: boolean } {
    const store = useArrangementStore.getState();
    const arrangement = store.arrangement;
    if (!arrangement) return { targetTrackIds: [] };
    const editing = useEditingContextStore.getState();
    const explicit = [...new Set(editing.viewports.arrangement.selection.trackIds)];
    if (explicit.length) return { targetTrackIds: arrangement.tracks.map((track) => track.id ?? track.ref).filter((id) => explicit.includes(id)) };
    let base = editing.enteredTrackId;
    if (!base && editing.enteredClipId) base = arrangement.tracks.find((track) => track.clips.some((clip) => clip.id === editing.enteredClipId))?.id ?? null;
    const { buffer } = useClipboardStore.getState();
    if (!base) base = buffer?.stretch?.firstTrackId ?? buffer?.buckets[0]?.sourceTrackId ?? null;
    const index = arrangement.tracks.findIndex((track) => (track.id ?? track.ref) === base);
    return { targetTrackIds: index < 0 ? [] : arrangement.tracks.slice(index).map((track) => track.id ?? track.ref), spaced: true };
}

/** `notes`: inside a clip, where what is pasted is notes and goes into it. */
export function paste(options: { atTick?: number; times?: number; notes?: boolean; toTrackIds?: string[] } = {}): boolean {
    const arrangementStore = useArrangementStore.getState();
    const arrangement = arrangementStore.arrangement;
    const clipboard = useClipboardStore.getState();
    if (!arrangement || !clipboard.buffer) return false;
    const editing = useEditingContextStore.getState();
    const { buffer: { originTick, durationTick }, taken } = clipboard;
    const { playOriginTick, playheadTick } = arrangementStore;
    // Nobody has pointed anywhere since the playhead stood in what was taken: a copy goes
    // right behind it, and what was cut comes back.
    const there = options.atTick === undefined && !options.notes && taken?.playhead === playOriginTick
        && playOriginTick >= originTick && playOriginTick <= originTick + durationTick;
    const position = Math.max(0, Math.round(options.atTick ?? (there ? originTick : options.notes ? playheadTick : playOriginTick)));
    const count = clipboard.notePasteAttempt(position) + Number(there && taken.stays);
    const grid = gridAt(timebase(arrangement), editing.gridUnit, position, editing.viewports.arrangement.pxPerTick, true).gridUnitTicks ?? 1;
    const spacingTick = options.notes ? Math.ceil(clipboard.buffer.durationTick / grid) * grid : clipboard.buffer.durationTick;
    const result = pasteCutBuffer(arrangement, clipboard.buffer, {
        atTick: position,
        ...(options.toTrackIds ? { targetTrackIds: options.toTrackIds } : resolveTargetTracks()),
        focusedClipId: editing.enteredClipId,
        times: options.times,
        repeatOffset: pasteOffset(position, count, spacingTick, grid),
        spacingTick,
        consume: options.notes ? 'notes' : 'all',
        mint: arrangementStore.mintId,
    });
    if (!result.verbs.length) return false;
    arrangementStore.apply(result.verbs);
    const context = useEditingContextStore.getState();
    // The tracks stay chosen: the next paste goes to them too.
    const { trackIds } = context.viewports.arrangement.selection;
    context.setSelection('arrangement', { clipIds: result.selectedClipIds ?? [], noteIds: result.selectedNoteIds ?? [], trackIds });
    context.beginSelectionOpHistory('arrangement');
    return true;
}

export function splitSelectedRange(): boolean {
    const store = useArrangementStore.getState();
    const arrangement = store.arrangement;
    const context = useEditingContextStore.getState();
    const range = context.viewports.arrangement.selection.timeRange;
    if (!arrangement || !range) return false;
    const result = splitRange(arrangement, range.fromTick, range.toTick, range.trackIds, store.mintId);
    if (!result.verbs.length) return false;
    store.apply(result.verbs);
    return true;
}

/** The stretch of time that is chosen: one that was drawn, or as far as the chosen clips go. */
function chosenTime(): [from: number, to: number] | null {
    const { timeRange, clipIds } = useEditingContextStore.getState().viewports.arrangement.selection;
    if (timeRange) return [timeRange.fromTick, timeRange.toTick];
    const chosen = (useArrangementStore.getState().arrangement?.tracks ?? []).flatMap((track) => track.clips).filter((clip) => clip.id && clipIds.includes(clip.id));
    return chosen.length ? [Math.min(...chosen.map((clip) => clip.startTick)), Math.max(...chosen.map((clip) => clip.startTick + clip.lengthTick))] : null;
}

/** Time comes into the whole song at `at`, or goes from there on: `by` ticks, fewer than none to take out. */
export function shiftSong(arrangement: Arrangement, at: number, by: number): Verb[] {
    return (by < 0 ? deleteTime(arrangement, at, at - by) : insertTime(arrangement, at, by)).verbs;
}

/** A part of the song goes to `at`, with all that sounds in it, or with `copy` is there once more. */
export const carryPart = (arrangement: Arrangement, { fromTick, toTick }: { fromTick: number; toTick: number }, at: number, copy: boolean): Verb[] => moveTime(arrangement, fromTick, toTick, at, copy).verbs;

const sectionsNow = (arrangement: Arrangement) => sectionSpans(arrangement.locations ?? [], arrangementLengthTicks(arrangement));

/** A section is chosen, and with it all that sounds in it. `toggle` takes it to those that are, or from them; `through` chooses as far as it. A mark has no stretch. */
export function chooseSection(id: string, toggle = false, through = false): void {
    const { arrangement } = useArrangementStore.getState();
    if (!arrangement) return;
    const { setSelection, viewports } = useEditingContextStore.getState();
    const { sectionIds: before } = viewports.arrangement.selection;
    const spans = sectionsNow(arrangement);
    let sectionIds = toggle ? (before.includes(id) ? before.filter((item) => item !== id) : [...before, id]) : [id];
    if (through) {
        const ends = spans.flatMap(({ location }, index) => (location.id === id || before.includes(location.id!) ? [index] : []));
        if (ends.length) sectionIds = spans.slice(Math.min(...ends), Math.max(...ends) + 1).map(({ location }) => location.id!);
    }
    const chosen = spans.filter(({ location }) => sectionIds.includes(location.id!));
    // Those with others between them are names only: one stretch of time would take the others too.
    const first = spans.indexOf(chosen[0]!);
    const together = chosen.length > 0 && chosen.length === sectionIds.length && spans.indexOf(chosen.at(-1)!) - first === chosen.length - 1;
    setSelection('arrangement', { sectionIds, timeRange: together ? { fromTick: chosen[0]!.fromTick, toTick: Math.max(...chosen.map(({ toTick }) => toTick)), trackIds: songTracks(arrangement) } : null });
}

/** The chosen stretch of time gets a name, which is written at once. `false`: none is chosen. */
export function nameChosenTime(): boolean {
    const store = useArrangementStore.getState();
    const { timeRange } = useEditingContextStore.getState().viewports.arrangement.selection;
    if (!store.arrangement || !timeRange) return false;
    const { verbs } = addSection(store.arrangement, timeRange.fromTick, timeRange.toTick, store.mintId);
    store.apply(verbs);
    const added = useArrangementStore.getState().arrangement?.locations?.at(-1)?.id;
    if (!added) return false;
    chooseSection(added);
    useEditingContextStore.setState({ namingLocationId: added });
    return true;
}

/** The chosen sections once more, right behind them. `false`: none is chosen. */
function duplicateSections(): boolean {
    const store = useArrangementStore.getState();
    const { sectionIds, timeRange } = useEditingContextStore.getState().viewports.arrangement.selection;
    if (!store.arrangement || !sectionIds.length || !timeRange) return false;
    store.apply(carryPart(store.arrangement, timeRange, timeRange.toTick, true));
    const after = useArrangementStore.getState().arrangement!;
    const long = timeRange.toTick - timeRange.fromTick;
    const copies = sectionsNow(after).filter(({ fromTick }) => fromTick >= timeRange.toTick && fromTick < timeRange.toTick + long).map(({ location }) => location.id!);
    useEditingContextStore.getState().setSelection('arrangement', { sectionIds: copies, timeRange: { ...timeRange, fromTick: timeRange.toTick, toTick: timeRange.toTick + long } });
    useEditingContextStore.getState().beginSelectionOpHistory('arrangement');
    return true;
}

/** Room for something new, as long as what is chosen and in front of it. With nothing chosen it is a bar where the playhead is. */
export function makeRoom(): boolean {
    const { arrangement, apply } = useArrangementStore.getState();
    if (!arrangement) return false;
    const at = Math.round(editPoint());
    const [from, to] = chosenTime() ?? [at, at + meterAt(timebase(arrangement), at).ticksPerBar];
    apply(shiftSong(arrangement, from, to - from));
    return true;
}

/** The chosen stretch goes from the song, and what is behind it comes up. */
export function takeTimeOut(): boolean {
    const { arrangement, apply } = useArrangementStore.getState();
    const chosen = chosenTime();
    if (!arrangement || !chosen) return false;
    apply(shiftSong(arrangement, chosen[0], chosen[0] - chosen[1]));
    useEditingContextStore.getState().clearSelection('arrangement');
    useEditingContextStore.getState().beginSelectionOpHistory('arrangement');
    return true;
}

/**
 * L, pressed at `at`: loop what was just played (`loopInk.ts`), else what is chosen, a
 * stretch of time or clips, and with nothing chosen the whole song. Said again for the
 * same stretch it turns the loop off, and on. `said`: when it was said, in words, so not in the rhythm.
 */
export function loopFromSelection(at?: number, said?: number): boolean {
    if (closeLoop(at, said)) return true;
    const store = useArrangementStore.getState();
    const { arrangement } = store;
    if (!arrangement) return false;
    const loop = arrangement.locations?.find((location) => location.kind === 'loop');
    const range = chosenTime() ?? (loop ? null : [0, arrangementLengthTicks(arrangement)]);
    if (loop && (!range || (range[0] === loop.startTick && range[1] === loop.endTick))) {
        store.setLoopEnabled(!store.loopEnabled);
        return true;
    }
    store.apply([{ kind: 'setLoopRange', location: { id: loop?.id ?? store.mintId('location'), name: loop?.name ?? 'Loop', kind: 'loop', startTick: range![0]!, endTick: range![1]! } }]);
    useArrangementStore.getState().setLoopEnabled(true);
    return true;
}

/** Duplicate is deliberately clipboard-neutral (BC-29). */
export function duplicateSelectedRange(): boolean {
    const store = useArrangementStore.getState();
    const arrangement = store.arrangement;
    const context = useEditingContextStore.getState();
    const selection = context.viewports.arrangement.selection;
    const range = selection.timeRange;
    if (!arrangement || !range) return false;
    const verbs = again(arrangement, range, store.mintId);
    if (!verbs.length) return false;
    store.apply(verbs);
    // The second one is in the hand, for a third.
    context.setSelection('arrangement', { timeRange: movedBy(range, range.toTick - range.fromTick) });
    context.beginSelectionOpHistory('arrangement');
    return true;
}

/** A marked part on its way by the arrows: the song it was taken from, how far it has gone, and what takes the last step back. */
let onItsWay: { song: Arrangement; marked: Stretch; by: number; lanes: number; back: Verb[]; step: HistoryEntry | undefined } | undefined;
const lastStep = () => { const { entries, cursor } = useHistoryStore.getState(); return entries[cursor - 1]; };

/**
 * The arrows: what is chosen goes `by` ticks along the song, or `lanes` tracks further
 * down. A marked part takes what it is of along; what it passes on its way comes back
 * when it has passed, as under a hand that pulls it.
 */
function moveChosen(by: number, lanes: number): boolean {
    const { arrangement, apply, mintId } = useArrangementStore.getState();
    const context = useEditingContextStore.getState();
    const { clipIds, timeRange } = context.viewports.arrangement.selection;
    if (!arrangement) return true;
    if (!timeRange) {
        const from = arrangement.tracks.filter((track) => track.clips.some((clip) => clip.id && clipIds.includes(clip.id))).map((track) => track.id ?? track.ref);
        const to = lanesDown(arrangement, { fromTick: 0, toTick: 0, trackIds: from }, lanes);
        if (to) apply(lanes
            ? arrangement.tracks.flatMap((track) => track.clips.flatMap((clip): Verb[] => (clip.id && !clip.locked && clipIds.includes(clip.id) ? [{ kind: 'moveClip', clipId: clip.id, startTick: clip.startTick, trackId: to[from.indexOf(track.id ?? track.ref)]! }] : [])))
            : nudge(arrangement, clipIds, Math.abs(by), by < 0 ? -1 : 1).verbs);
        return true;
    }
    const goesOn = onItsWay?.step && onItsWay.step === lastStep() && onItsWay.marked.toTick + onItsWay.by === timeRange.toTick && onItsWay.marked.fromTick + onItsWay.by === timeRange.fromTick;
    const { song, marked, back, ...so } = goesOn ? onItsWay! : { song: arrangement, marked: timeRange, by: 0, lanes: 0, back: [] };
    const next = { by: Math.max(-marked.fromTick, so.by + by), lanes: so.lanes + lanes };
    const trackIds = lanesDown(song, marked, next.lanes);
    if (!trackIds || (next.by === so.by && next.lanes === so.lanes)) return true;
    const verbs = carried(song, marked, next.by, next.lanes, false, mintId);
    apply([...back, ...verbs]);
    onItsWay = { song, marked, ...next, back: applyVerbs(song, verbs).inverse, step: lastStep() };
    context.setSelection('arrangement', { timeRange: { ...movedBy(marked, next.by), trackIds } });
    context.beginSelectionOpHistory('arrangement');
    return true;
}

export const moveChosenDown = (lanes: 1 | -1): boolean => moveChosen(0, lanes);

/** Along the song by what the grid shows, a sixteenth of that, or a bar. */
export function nudgeChosen(way: 1 | -1, step: 'grid' | 'fine' | 'bar'): boolean {
    const { arrangement } = useArrangementStore.getState();
    if (!arrangement) return true;
    const tb = timebase(arrangement);
    const { gridUnit, viewports } = useEditingContextStore.getState();
    const from = chosenTime()?.[0] ?? 0;
    if (step === 'bar') return moveChosen(barsOn(tb, from, way) - from, 0);
    const grid = gridAt(tb, gridUnit, from, viewports.arrangement.pxPerTick, true).gridUnitTicks ?? 1;
    return moveChosen(way * (step === 'fine' ? Math.max(1, Math.round(grid / 16)) : grid), 0);
}

/** The tracks that are chosen, in the order of the song. */
export function chosenTracks(): ArrangementTrack[] {
    const { trackIds } = useEditingContextStore.getState().viewports.arrangement.selection;
    return (useArrangementStore.getState().arrangement?.tracks ?? []).filter((track) => trackIds.includes(track.id ?? track.ref));
}

/** The clips that are chosen, in the order of the song. */
export function chosenClips(): Array<ArrangementClip & { id: string }> {
    const ids = new Set(useEditingContextStore.getState().viewports.arrangement.selection.clipIds);
    return (useArrangementStore.getState().arrangement?.tracks ?? []).flatMap((track) => track.clips).filter((clip): clip is ArrangementClip & { id: string } => clip.id !== undefined && ids.has(clip.id));
}

/** The chosen clips that are sound: only these swell and fade. */
export function chosenSounds(): Array<ArrangementClip & { id: string }> {
    const sources = useArrangementStore.getState().arrangement?.sources;
    return chosenClips().filter(({ sourceId }) => sources?.[sourceId]?.kind === 'audio');
}

/** Let the chosen sounds come in or go out over a bar, or half of a shorter one. The corner of a clip draws it longer or shorter. */
export function fadeSelection(edge: 'in' | 'out'): void {
    const { arrangement, apply } = useArrangementStore.getState();
    if (!arrangement) return;
    const tb = timebase(arrangement);
    apply(chosenSounds().map(({ id, startTick, lengthTick, fadeIn, fadeOut }) => {
        const bar = meterAt(tb, startTick).ticksPerBar;
        const [was, other] = edge === 'in' ? [fadeIn, fadeOut] : [fadeOut, fadeIn];
        return { kind: 'setClipFade' as const, clipId: id, edge, fade: { ...was, lengthTick: Math.min(bar, Math.round(lengthTick / 2), lengthTick - (other?.lengthTick ?? 0)) } };
    }));
}

/** How far on a second one of something goes: right behind the first, on the grid. */
export const stepBehind = (length: number, grid: number): number => Math.max(1, Math.ceil(length / grid - 0.01) * grid);

/** How far on the chosen clips are put down again. */
export function duplicateStep(): number {
    const { arrangement } = useArrangementStore.getState();
    const clips = chosenClips();
    if (!arrangement || !clips.length) return 0;
    const { gridUnit, viewports } = useEditingContextStore.getState();
    const from = Math.min(...clips.map((clip) => clip.startTick));
    const length = Math.max(...clips.map((clip) => clip.startTick + clip.lengthTick)) - from;
    return stepBehind(length, gridAt(timebase(arrangement), gridUnit, from, viewports.arrangement.pxPerTick, true).gridUnitTicks ?? 1);
}

/** Another of the chosen clips, or of the stretch of time that is chosen, right behind them. */
export function duplicateSelection(): boolean {
    if (duplicateSections() || duplicateSelectedRange()) return true;
    const store = useArrangementStore.getState();
    const step = duplicateStep();
    if (!store.arrangement || !step) return false;
    const result = duplicateClips(store.arrangement, chosenClips().map((clip) => clip.id), step, store.mintId);
    store.apply(result.verbs);
    useEditingContextStore.getState().setSelection('arrangement', { clipIds: result.selectedClipIds ?? [] });
    return true;
}

/** Cut the chosen clips in two at `atTick`. `false`: none of them lies there. */
export function splitSelectionAt(atTick: number): boolean {
    const store = useArrangementStore.getState();
    if (!store.arrangement) return false;
    const result = splitAt(store.arrangement, useEditingContextStore.getState().viewports.arrangement.selection.clipIds, atTick, store.mintId);
    if (!result.verbs.length) return false;
    store.apply(result.verbs);
    useEditingContextStore.getState().setSelection('arrangement', { clipIds: result.selectedClipIds ?? [] });
    return true;
}

/** Where an edit without a hand goes: the playhead, or where it is on its way to. */
export function editPoint(): number {
    const { arrangement, transportPending, pendingSeekSample, playheadTick } = useArrangementStore.getState();
    return arrangement && transportPending === 'seek' && pendingSeekSample != null ? sampleToTick(buildTempoMap(arrangement), pendingSeekSample) : playheadTick;
}

/** Silence each of the chosen clips, or let it be heard again. */
export function muteSelection(): boolean {
    const { arrangement, apply, mintId } = useArrangementStore.getState();
    const { timeRange } = useEditingContextStore.getState().viewports.arrangement.selection;
    if (arrangement && timeRange) {
        const verbs = silenced(arrangement, timeRange, mintId);
        if (verbs.length) apply(verbs);
        return verbs.length > 0;
    }
    const clips = chosenClips();
    if (!clips.length) return false;
    useArrangementStore.getState().apply(clips.map((clip) => ({ kind: 'setClipMute' as const, clipId: clip.id, mute: !clip.mute })));
    return true;
}

/** The sounds the chosen clips play. */
function chosenSources(): AudioSource[] {
    const sources = useArrangementStore.getState().arrangement?.sources;
    const sounds = chosenClips().flatMap(({ sourceId }) => (sources?.[sourceId]?.kind === 'audio' ? [sources[sourceId]] : []));
    return [...new Set(sounds)];
}

/** Whether every chosen clip is a sound, and all of them follow the song's tempo already; null where one is not a sound. */
export function followsTempo(): boolean | null {
    const sounds = chosenSources();
    const { sources } = useArrangementStore.getState().arrangement ?? {};
    if (!sounds.length || chosenClips().some(({ sourceId }) => sources?.[sourceId]?.kind !== 'audio')) return null;
    return sounds.every((sound) => sound.naturalBpm);
}

/**
 * The chosen sounds follow the song's tempo from now on, a loop at once from
 * its own and any other from the one it is heard at now; or, when all of them
 * do, each plays at its own speed again.
 */
export async function toggleFollowsTempo(): Promise<void> {
    const off = followsTempo();
    if (off === null) return;
    const sounds = chosenSources().filter((sound) => off || !sound.naturalBpm);
    const found = off ? [] : await Promise.all(sounds.map(loopTempo));
    const { arrangement, apply } = useArrangementStore.getState();
    const verbs = sounds.flatMap(({ id }, at) => (arrangement?.sources?.[id] ? [{ kind: 'setSourceBpm' as const, sourceId: id, bpm: off ? undefined : found[at] || arrangement.tempoBpm }] : []));
    if (verbs.length) apply(verbs);
}

/** Where the keys went from take to take last, and the clips they chose there: a take may be shorter or longer than that. */
let going: { chosen: string; stretch: TimeRangeSelection } | null = null;
const whereTheyLie = (clips: readonly ArrangementClip[]): string => clips.map((clip) => `${clip.id} ${clip.startTick} ${clip.lengthTick}`).sort().join();

/** The stretch of time takes are chosen for: the one that is chosen, or where the chosen clips lie. */
function takeStretch(): TimeRangeSelection | null {
    const { timeRange } = useEditingContextStore.getState().viewports.arrangement.selection;
    if (timeRange) return timeRange;
    const clips = chosenClips();
    if (!clips.length) return null;
    if (going?.chosen === whereTheyLie(clips)) return going.stretch;
    return {
        fromTick: Math.min(...clips.map((clip) => clip.startTick)),
        toTick: Math.max(...clips.map((clip) => clip.startTick + clip.lengthTick)),
        trackIds: tracksOfChosenClips().map((track) => track.id ?? track.ref),
    };
}

function tracksOfChosenClips(): ArrangementTrack[] {
    const clips = new Set<ArrangementClip>(chosenClips());
    return (useArrangementStore.getState().arrangement?.tracks ?? []).filter((track) => track.clips.some((clip) => clips.has(clip)));
}

/**
 * Hear the next take of what is chosen, or with -1 the one before. A stretch of
 * time stays chosen, and in place of a clip the one that is heard now is, so the
 * key goes on from take to take while a loop plays. Undefined: there is no other
 * take.
 */
export function hearTake(way: 1 | -1): { take: number; of: number } | undefined {
    const store = useArrangementStore.getState();
    const stretch = takeStretch();
    if (!store.arrangement || !stretch) return undefined;
    const { fromTick, toTick, trackIds } = stretch;
    const verbs = stepTake(store.arrangement, trackIds, fromTick, toTick, way, store.mintId);
    if (!verbs.length) return undefined;
    store.apply(verbs);
    const song = useArrangementStore.getState().arrangement!;
    const heard: ArrangementClip[] = [];
    let first: { take: number; of: number } | undefined;
    for (const track of song.tracks) {
        if (!trackIds.includes(track.id ?? track.ref)) continue;
        const { takes, at } = takeHeard(song, track, fromTick, toTick);
        if (takes.length < 2 || at === undefined) continue;
        first ??= { take: at + 1, of: takes.length };
        const picks = picksOf(song, track);
        const those = track.clips.filter((clip) => picks.get(clip) === takes[at] && clip.startTick < toTick && clip.startTick + clip.lengthTick > fromTick);
        heard.push(...(those.length ? those : [takes[at]!]));
    }
    const { viewports, setSelection } = useEditingContextStore.getState();
    if (!viewports.arrangement.selection.timeRange && heard.length) {
        going = { chosen: whereTheyLie(heard), stretch };
        setSelection('arrangement', { clipIds: heard.map((clip) => clip.id!) });
    }
    return first;
}

/** The tracks of the chosen clips that have takes where those lie. */
export function tracksWithTakes(): string[] {
    const { arrangement } = useArrangementStore.getState();
    if (!arrangement) return [];
    const clips = chosenClips();
    return tracksOfChosenClips()
        .filter((track) => clips.some((clip) => track.clips.includes(clip) && takesIn(arrangement, track, clip.startTick, clip.startTick + clip.lengthTick).length > 1))
        .map((track) => track.id ?? track.ref);
}

/** Of the takes the chosen clips lie among, keep what is heard, and nothing else. */
export function keepHeardTakes(): void {
    const { apply, mintId } = useArrangementStore.getState();
    const trackIds = tracksWithTakes();
    const verbs: Verb[] = [];
    const clipIds: string[] = [];
    const chosen = new Set<string | undefined>(chosenClips().map((clip) => clip.id));
    for (const track of useArrangementStore.getState().arrangement?.tracks ?? []) {
        if (!trackIds.includes(track.id ?? track.ref)) continue;
        const done = new Set<string>();
        for (const clip of track.clips) {
            if (!chosen.has(clip.id) || done.has(clip.id!)) continue;
            const kept = keepHeard(useArrangementStore.getState().arrangement!, track, clip, mintId);
            for (const verb of kept.verbs) if (verb.kind === 'removeClip') done.add(verb.clipId);
            verbs.push(...kept.verbs);
            clipIds.push(...kept.clipIds);
        }
        useTrackLaneViewStore.getState().showTakes(track.id ?? track.ref, false);
    }
    if (!verbs.length) return;
    apply(verbs);
    useEditingContextStore.getState().setSelection('arrangement', { clipIds });
}
