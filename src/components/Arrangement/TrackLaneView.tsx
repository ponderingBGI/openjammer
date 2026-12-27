import { memo, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { Arrangement, ArrangementClip, ArrangementNote, ArrangementTrack } from '../../song/types';
import { useArrangementStore } from '../../store/arrangementStore';
import { growPitchRange, initialPitchRange, laneId, useTrackLaneViewStore } from '../../store/trackLaneViewStore';
import { heardLayer, phraseWindow, shownPhrase, useInk, type Phrase } from '../../song/ink';
import type { OpenLane } from '../../song/beginSong';
import { ClipView } from './ClipView';
import { EmptyTimeline } from './EmptyTimeline';
import { InkView } from './InkView';
import { TrackHeader } from './TrackHeader';
import { useEditingContextStore } from '../../store/editingContextStore';
import { useGraphStore } from '../../store/graphStore';
import { betweenPitches, fitPitches, KeyBed, openingPitches, PianoRoll, playsDrums, StripSwitch, VELOCITY_HEIGHT } from '../PianoRoll';
import { AutomationLaneView } from './AutomationLaneView';
import { AUTOMATION_LANE_HEIGHT } from './automationLine';
import { RecordGhost } from './RecordGhost';
import { timebase, type Timebase } from '../../song/time';
import { ownPointerGesture } from './pointerGestureLifetime';
import { useComparing } from '../../core/compare';
import { useCoreLive } from '../../core/coreLiveStore';
import { trackTint } from './trackTint';
import { CLIP_NAME_HEIGHT, meeting, NAMED_LANE, pitchRows, sharesOf, type Share } from './geometry';
import { registerTimelineFrameWriter } from './sharedAnimationFrame';
import { clipName } from '../../song/clipName';
import { cardsOfTrack } from './cardLanes';
import { groupsOf, isGroup, membersOf } from '../../song/groups';
import { GroupLane } from './GroupLane';
import { TakesView } from './TakesView';
import { isCovered, picksOf, takesIn } from '../../song/takes';
import { MarkedPart } from './MarkedPart';

const INK = 'ink';
/** The least a clip is wide, free of others, to say which take it is. */
const TAKE_ROOM_PX = 52;
const EMPTY_IDS: string[] = [];
const EMPTY_SET: ReadonlySet<string> = new Set();
const EMPTY_GHOSTS: ReturnType<typeof useArrangementStore.getState>['ghostNotes'] = [];
const EMPTY_NOTES: ArrangementNote[] = [];

/** How the sounds of a track share its lane, with the one that is being sung over them: they make room once it reaches them. */
function useShares(track: ArrangementTrack, sources: Arrangement['sources'], phrase: Phrase | null, tb: Timebase): ReadonlyMap<string, Share> {
    const { ppq } = tb;
    const sounds = useMemo(() => track.clips.filter((clip) => sources?.[clip.sourceId]?.kind === 'audio'), [track.clips, sources]);
    /** Until when what is sung was looked at. */
    const [at, setAt] = useState(0);
    const take = phrase?.take;
    useEffect(() => {
        if (!phrase || !take || take.over || !sounds.length) return;
        const reached = (now: number) => {
            const { from, to } = phraseWindow(phrase, track, tb, now);
            return sounds.filter((clip) => to - clip.startTick > meeting(clip, { lengthTick: to - from }, ppq)).length;
        };
        let last = -1;
        return registerTimelineFrameWriter((now) => {
            const count = reached(now);
            if (count !== last) setAt(now);
            last = count;
        });
    }, [phrase, take, track, sounds, tb, ppq]);
    return useMemo(() => {
        if (!phrase?.take) return sharesOf(sounds, ppq);
        const { from, to } = phraseWindow(phrase, track, tb, Math.max(at, phrase.startedAt));
        return sharesOf([...sounds, { id: INK, startTick: from, lengthTick: to - from, layerIndex: heardLayer(track, from, to) }], ppq);
    }, [sounds, phrase, track, tb, ppq, at]);
}

interface TrackLaneViewProps {
    track: ArrangementTrack;
    arrangement: Arrangement;
    pxPerTick: number;
    visibleStartTick: number;
    visibleEndTick: number;
    /** What it has now, and what it has with a clip open. */
    laneHeight: number;
    openHeight: number;
    /** Of its takes, where they lie open under it. */
    takesHeight?: number;
    /**
     * The track's ABSOLUTE index in the arrangement — the alternating lane tint
     * has to follow the song, not the mounted slice, or the stripes would swap
     * under the eye every time virtualization re-windows.
     */
    index?: number;
    /** There is no track yet: the lane is of an instrument that is played, or of a song that is not there. */
    blank?: boolean;
    /** That instrument. */
    lane?: OpenLane;
    /** Sounds are held over it, to go on this track. */
    soundOver?: boolean;
    /** The room under it for the tracks sounds are about to make. */
    gap?: number;
    /** How much of it is in sight, 0 to 1, while a group it is in folds. */
    shown?: number;
    /** Whether any track in the arrangement is soloed (precomputed by parent). */
    anySolo?: boolean;
    /** Precomputed arrangement timebase shared across lanes. */
    timebase?: ReturnType<typeof timebase>;
}

function sameTrackLaneProps(prev: TrackLaneViewProps, next: TrackLaneViewProps): boolean {
    if (
        prev.track !== next.track ||
        prev.pxPerTick !== next.pxPerTick ||
        prev.visibleStartTick !== next.visibleStartTick ||
        prev.visibleEndTick !== next.visibleEndTick ||
        prev.laneHeight !== next.laneHeight ||
        prev.openHeight !== next.openHeight ||
        prev.takesHeight !== next.takesHeight ||
        prev.index !== next.index ||
        prev.blank !== next.blank ||
        prev.lane !== next.lane ||
        prev.soundOver !== next.soundOver ||
        prev.gap !== next.gap ||
        prev.shown !== next.shown ||
        prev.anySolo !== next.anySolo ||
        prev.timebase !== next.timebase
    ) return false;
    if (prev.arrangement === next.arrangement) return true;
    // Only skip when parent precomputed solo/timebase and this is an ungrouped, non-group lane whose own track & shared song data did not change.
    if (prev.anySolo === undefined || next.anySolo === undefined) return false;
    if (prev.track.into || next.track.into) return false;
    if (
        prev.arrangement.sources !== next.arrangement.sources ||
        prev.arrangement.locations !== next.arrangement.locations ||
        prev.arrangement.key !== next.arrangement.key ||
        prev.arrangement.ppq !== next.arrangement.ppq ||
        prev.arrangement.tempoBpm !== next.arrangement.tempoBpm ||
        prev.arrangement.tempos !== next.arrangement.tempos ||
        prev.arrangement.tracks.length !== next.arrangement.tracks.length
    ) return false;
    const trackId = next.track.id ?? next.track.ref;
    if (useTrackLaneViewStore.getState().openLanes[trackId]) return false;
    return !isGroup(prev.arrangement.tracks, trackId) && !isGroup(next.arrangement.tracks, trackId);
}

/** Rendered when something of its own changes, and not for each step of a scroll. */
export const TrackLaneView = memo(function TrackLaneView({ track, arrangement, pxPerTick, visibleStartTick, visibleEndTick, laneHeight, openHeight, takesHeight = 0, index = 0, blank = false, lane, soundOver = false, gap = 0, shown = 1, anySolo, timebase: sharedTimebase }: TrackLaneViewProps) {
    const trackId = track.id ?? track.ref;
    const trackClipIds = useMemo(() => {
        const set = new Set<string>();
        for (let i = 0; i < track.clips.length; i++) {
            const id = track.clips[i]!.id;
            if (id !== undefined) set.add(id);
        }
        return set;
    }, [track.clips]);
    // A track that is new takes over from the lane its first notes were played into: they dry where they are.
    const rememberedRange = useTrackLaneViewStore((state) => state.pitchRanges[trackId] ?? state.pitchRanges[laneId(track.ref)]);
    const rememberPitchRange = useTrackLaneViewStore((state) => state.rememberPitchRange);
    const selectedClipIds = useEditingContextStore(useShallow((state) => {
        const allSelected = state.viewports.arrangement.selection.clipIds;
        if (allSelected.length === 0 || trackClipIds.size === 0) return EMPTY_IDS;
        const mine: string[] = [];
        for (let i = 0; i < allSelected.length; i++) {
            const id = allSelected[i]!;
            if (trackClipIds.has(id)) mine.push(id);
        }
        return mine.length ? mine : EMPTY_IDS;
    }));
    const selectedClipSet = useMemo(() => (selectedClipIds.length ? new Set(selectedClipIds) : EMPTY_SET), [selectedClipIds]);
    const isTrackSelected = useEditingContextStore((state) => state.viewports.arrangement.selection.trackIds.includes(trackId));
    const dragActive = useEditingContextStore((state) => state.dragActive);
    const activeClipDragIds = useEditingContextStore((state) => (state.dragActive ? state.activeClipDragIds : EMPTY_IDS));
    const isDropTarget = useEditingContextStore((state) => state.clipDragPreview?.hoveredTrackId === trackId);
    const dropLocked = useEditingContextStore((state) => state.clipDragPreview?.hoveredTrackId === trackId && state.clipDragPreview.locked === true);
    const open = useTrackLaneViewStore((state) => state.openLanes[trackId]);
    const isInside = useTrackLaneViewStore((state) => state.inside?.trackId === trackId);
    const visibleAutomationId = useTrackLaneViewStore((state) => state.automationLaneByTrack[trackId]);
    const visibleAutomation = (track.automation ?? []).find((lane) => lane.id === visibleAutomationId);
    /** Its card on the canvas is chosen. */
    const cardChosen = useGraphStore((state) => state.selectedNodeIds.size > 0 && cardsOfTrack(track).some((card) => state.selectedNodeIds.has(card)));
    const armed = useArrangementStore((state) => state.armedTrackIds.includes(trackId));
    const isRecording = useArrangementStore((state) => state.isRecording);
    const recordStartTick = useArrangementStore((state) => state.recordStartTick);
    const ghostNotes = useArrangementStore((state) => state.ghostNotes);
    const taken = useMemo(() => (ghostNotes.length ? ghostNotes.filter((note) => note.trackId === trackId) : EMPTY_GHOSTS), [ghostNotes, trackId]);
    const sourceStats = useMemo(() => {
        let min = Infinity;
        let max = -Infinity;
        let count = 0;
        for (let ci = 0; ci < track.clips.length; ci++) {
            const source = arrangement.sources?.[track.clips[ci]!.sourceId];
            if (source?.kind !== 'midi') continue;
            const notes = source.notes;
            count += notes.length;
            for (let ni = 0; ni < notes.length; ni++) {
                const p = notes[ni]!.pitch;
                if (p < min) min = p;
                if (p > max) max = p;
            }
        }
        return { min, max, count };
    }, [arrangement.sources, track.clips]);
    const phrase = useInk((state) => shownPhrase(state, track.ref));
    const fallbackTb = useMemo(() => (sharedTimebase ? null : timebase(arrangement)), [sharedTimebase, arrangement]);
    const tb = sharedTimebase ?? fallbackTb!;
    const shares = useShares(track, arrangement.sources, phrase, tb);
    let min = sourceStats.min;
    let max = sourceStats.max;
    let totalNotes = sourceStats.count;
    if (phrase?.notes.length) {
        totalNotes += phrase.notes.length;
        for (let i = 0; i < phrase.notes.length; i++) {
            const p = phrase.notes[i]!.pitch;
            if (p < min) min = p;
            if (p > max) max = p;
        }
    }
    if (taken.length) {
        totalNotes += taken.length;
        for (let i = 0; i < taken.length; i++) {
            const p = taken[i]!.pitch;
            if (p < min) min = p;
            if (p > max) max = p;
        }
    }
    const range = rememberedRange ? growPitchRange(rememberedRange, min, max) : initialPitchRange(min, max);
    const isDrawn = totalNotes > 0;
    // Notes that a hand carries over it are not its own yet.
    useEffect(() => { if (isDrawn && !useArrangementStore.getState().isGestureOpen()) rememberPitchRange(trackId, range); }, [isDrawn, rememberPitchRange, trackId, range]);
    const layered = track.clips.some((clip) => clip.layerIndex);
    const picks = useMemo(() => picksOf(arrangement, track), [arrangement, track]);
    // What lies whole under other takes is not heard, and is seen where the takes lie open.
    const clips = track.clips.filter((clip) => !(layered && isCovered(track, clip))).filter((clip) => (dragActive && clip.id !== undefined && activeClipDragIds.includes(clip.id)) || (clip.startTick + clip.lengthTick >= visibleStartTick && clip.startTick <= visibleEndTick))
        // A take over another is drawn over it, whichever came into the song first.
        .sort((a, b) => (a.layerIndex ?? 0) - (b.layerIndex ?? 0));
    /** Which of the takes that lie where a clip lies it shows, from 1. */
    const takeOf = (clip: ArrangementClip) => {
        const end = clip.startTick + clip.lengthTick;
        if (!layered) return undefined;
        // Said where it can be read: not under another, and not of sounds that are heard at once.
        const over = track.clips.filter((other) => other !== clip && !other.mute && other.startTick < end && (other.layerIndex ?? 0) >= (clip.layerIndex ?? 0));
        if ((end - Math.max(clip.startTick, ...over.map((other) => other.startTick + other.lengthTick))) * pxPerTick < TAKE_ROOM_PX) return undefined;
        const takes = takesIn(arrangement, track, clip.startTick, end, picks);
        return takes.length > 1 ? { at: takes.indexOf(picks.get(clip) ?? clip) + 1, of: takes.length } : undefined;
    };
    const sight = { left: visibleStartTick * pxPerTick, width: (visibleEndTick - visibleStartTick) * pxPerTick };
    /** Where the clips begin, in order, for where the next one is. */
    const starts = useMemo(() => track.clips.map((clip) => clip.startTick).sort((a, b) => a - b), [track.clips]);
    /** How far a clip can be repeated: to where the next begins, and not at all from under another. */
    const roomFor = (clip: ArrangementClip) => {
        const end = clip.startTick + clip.lengthTick;
        const under = picks.has(clip) || track.clips.some((other) => other !== clip && other.startTick < end && other.startTick + other.lengthTick > end);
        if (under) return end;
        let lo = 0;
        let hi = starts.length;
        while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (starts[mid]! < end) lo = mid + 1;
            else hi = mid;
        }
        return lo < starts.length ? starts[lo]! : Infinity;
    };
    const tint = trackTint(track);
    /*
     * Soloed elsewhere: every lane that is NOT the one you are hearing drops to
     * 55%. The eye should be able to answer "what am I listening to" without
     * reading a single S button. Of the song and the finished one beside it,
     * it is one or the other. What tracks share is heard with the one that is.
     */
    const { tracks } = arrangement;
    /** The groups it is in, the outermost first, and, of a group, all that is in it: a solo of any of them lets it be heard. */
    const ups = useMemo(() => groupsOf(tracks, trackId).reverse().flatMap((id) => tracks.find((item) => (item.id ?? item.ref) === id) ?? []), [tracks, trackId]);
    const group = useMemo(() => isGroup(tracks, trackId), [tracks, trackId]);
    const folded = useTrackLaneViewStore((state) => (group ? state.folds[trackId] ?? 0 : undefined));
    const comparing = useComparing();
    const hasSolo = anySolo ?? tracks.some((item) => item.solo === true);
    const dimmed = track.aside ? !comparing : comparing || !track.shared && hasSolo && ![track, ...ups, ...(group ? membersOf(tracks, trackId) : [])].some((item) => item.solo === true);
    const silent = [track, ...ups].some((item) => item.mute === true);
    /*
     * An instrument whose plugin stopped is silent, and the clips it plays must
     * say so. The engine names the plugin by its node, which is what a track's
     * `ref` is.
     */
    const faulted = useCoreLive((state) => state.plugins[track.ref]?.state === 'stopped');
    /*
     * The clip one is inside of. The lane shows the same notes all the way: from
     * the pitches and the row height of the closed clip to those of the open one,
     * and what else is in the lane goes along with them.
     */
    const openClip = open && track.clips.find((clip) => clip.id === open.clipId);
    const openSource = openClip && arrangement.sources?.[openClip.sourceId];
    const at = openSource?.kind === 'midi' ? open!.at : 0;
    const drums = openSource?.kind === 'midi' && (open!.drums ?? playsDrums(arrangement, track, openSource.notes));
    const room = openHeight - 8 - CLIP_NAME_HEIGHT - VELOCITY_HEIGHT;
    const fallbackOpenNotes = useMemo(() => (openSource?.kind === 'midi' && openSource.notes.length === 0 ? track.clips.flatMap((clip) => {
        const source = arrangement.sources?.[clip.sourceId];
        return source?.kind === 'midi' ? source.notes : [];
    }) : EMPTY_NOTES), [openSource, arrangement.sources, track.clips]);
    const look = openSource?.kind === 'midi' ? fitPitches(open!.pitches ?? openingPitches(openSource.notes.length ? openSource.notes : fallbackOpenNotes, room, drums, track.name), room, drums) : range;
    const pitches = useMemo(() => betweenPitches(range, look, at), [range, look, at]);
    const below = 4 + (VELOCITY_HEIGHT - 4) * at;
    // The strip for a name stands above the notes where a clip has one to say; the open clip has its own.
    const named = laneHeight >= NAMED_LANE && (faulted || track.clips.some((clip) => clipName(clip, arrangement.sources?.[clip.sourceId], track.name ?? track.ref) !== undefined));
    const above = named ? CLIP_NAME_HEIGHT : 4 + (CLIP_NAME_HEIGHT - 4) * at;
    const height = laneHeight - 8;
    const { top, row } = pitchRows(pitches, height, { above, below });
    // Once there, the view is the hand's: a note put in higher up does not move the others.
    const settled = isInside && at === 1 && !open?.pitches;
    useEffect(() => { if (settled) useTrackLaneViewStore.getState().lookInside({ pitches: look }); }, [settled, look]);
    const held = phrase?.notes.filter((note) => note.down).map((note) => note.pitch) ?? [];
    const punch = arrangement.locations?.find((location) => location.kind === 'punch' && location.endTick !== undefined);
    const ghostStart = Math.max(recordStartTick ?? 0, punch?.startTick ?? 0);
    const ghostEnd = punch?.endTick ?? Number.POSITIVE_INFINITY;
    // Nothing, for most of them: a header with nothing new is not rendered again.
    const within = ups.length || at > 0 || isInside ? <>
            {ups.map((up, depth) => <span key={up.id ?? up.ref} className="arrangement-track__into" style={{ left: `calc(${depth} * var(--step-in))`, background: trackTint(up) }} />)}
            {at > 0 && <KeyBed trackRef={track.ref} pitches={pitches} top={4 + top} row={row} height={height - top - below} drums={drums} at={at} held={held} />}
            {isInside && !drums && openSource?.kind === 'midi' && <StripSwitch height={VELOCITY_HEIGHT} at={at} />}
    </> : undefined;
    return (
        <div className={`arrangement-track${visibleAutomation ? ' has-automation' : ''}${isTrackSelected ? ' is-selected' : ''}${cardChosen ? ' is-card-chosen' : ''}${at ? ' is-open' : ''}${isDropTarget ? (dropLocked ? ' is-drop-invalid' : ' is-drop-target') : soundOver ? ' is-drop-target' : ''}${index % 2 === 1 ? ' is-odd' : ''}${dimmed ? ' is-dimmed' : ''}${shown < 1 ? ' is-folding' : ''}`} data-track-id={trackId} role="listitem" aria-label={track.name ?? track.ref} style={{ height: (laneHeight + takesHeight + (visibleAutomation ? AUTOMATION_LANE_HEIGHT : 0)) * shown, marginBottom: gap, gridTemplateRows: [laneHeight, ...(takesHeight ? [takesHeight] : []), ...(visibleAutomation ? [AUTOMATION_LANE_HEIGHT] : [])].map((row) => `${row}px`).join(' '), '--track-tint': tint, '--open': at, '--in': ups.length } as CSSProperties}>
            <TrackHeader track={track} arrangement={arrangement} laneHeight={laneHeight} blank={blank} silent={silent} folded={folded}>
                {within}
            </TrackHeader>
            <div className={`arrangement-lane${silent ? ' is-muted' : ''}`} style={{ height: laneHeight }} role="list" onPointerDownCapture={() => useEditingContextStore.setState({ enteredTrackId: trackId })}>
                {group && <GroupLane arrangement={arrangement} groupId={trackId} pxPerTick={pxPerTick} visibleStartTick={visibleStartTick} visibleEndTick={visibleEndTick} laneHeight={laneHeight} folded={folded ?? 0} />}
                {openSource?.kind === 'midi' && <div role="listitem" className="arrangement-lane__open">
                    <PianoRoll
                        key={openClip!.id} arrangement={arrangement} track={track} clip={openClip as typeof openClip & { id: string }} source={openSource} pxPerTick={pxPerTick}
                        height={height} top={top} row={row} pitches={pitches} drums={drums} at={at} active={isInside} visibleStartTick={visibleStartTick} visibleEndTick={visibleEndTick}
                    />
                </div>}
                {clips.map((clip) => {
                    if (openSource && clip === openClip) return null;
                    const source = arrangement.sources?.[clip.sourceId];
                    return source && clip.id ? <ClipView key={clip.id} clip={clip} sight={sight} source={source} trackName={track.name ?? track.ref} trackId={trackId} range={pitches} above={above} below={below} beside={at > 0} pxPerTick={pxPerTick} laneHeight={laneHeight} share={shares.get(clip.id)} timebase={tb} until={roomFor(clip)} selected={selectedClipSet.has(clip.id)} faulted={faulted} take={takeOf(clip)} onEnter={source.kind === 'midi' ? (atTick) => useTrackLaneViewStore.getState().enterClip(trackId, clip.id!, atTick) : at > 0 ? () => useTrackLaneViewStore.getState().leaveClip() : undefined} onSelect={(event, phase) => {
                        event.stopPropagation();
                        const context = useEditingContextStore.getState();
                        if (phase === 'press') context.beginSelectionOp('arrangement');
                        const current = context.viewports.arrangement.selection.clipIds;
                        const primary = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey;
                        const extend = event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
                        if (primary && phase === 'press') {
                            context.setSelection('arrangement', { clipIds: current.includes(clip.id!) ? current.filter((id) => id !== clip.id) : [...current, clip.id!] });
                        } else if (extend && phase === 'press') {
                            const live = useArrangementStore.getState().arrangement ?? arrangement;
                            const selected = live.tracks.flatMap((item) => item.clips).filter((item) => item.id !== undefined && current.includes(item.id));
                            const from = selected.length ? Math.min(...selected.map((item) => item.startTick)) : clip.startTick;
                            const to = Math.max(clip.startTick + clip.lengthTick, ...(selected.map((item) => item.startTick + item.lengthTick)));
                            const ids = live.tracks.flatMap((item) => item.clips).filter((item) => item.startTick < to && item.startTick + item.lengthTick > Math.min(from, clip.startTick)).map((item) => item.id!);
                            context.setSelection('arrangement', { clipIds: [...new Set([...current, ...ids])] });
                        } else if (!primary && !extend && ((phase === 'press' && !current.includes(clip.id!)) || phase === 'release')) {
                            context.setSelection('arrangement', { clipIds: [clip.id!] });
                        }
                        if (phase === 'release') context.commitSelectionOp('arrangement');
                    }} /> : null;
                })}
                {blank && <EmptyTimeline lane={lane} pxPerTick={pxPerTick} ticksPerBar={tb.ticksPerBar} />}
                {phrase && <InkView key={phrase.id} phrase={phrase} on={blank ? lane! : trackId} track={track} pxPerTick={pxPerTick} timebase={tb} laneHeight={laneHeight} pitches={pitches} above={above} below={below} inside={at > 0} sight={sight} share={shares.get(INK)} />}
                {isRecording && armed && recordStartTick !== null && <RecordGhost startTick={ghostStart} endTick={ghostEnd} pxPerTick={pxPerTick} laneHeight={laneHeight} notes={taken} pitchRange={pitches} above={above} below={below} />}
                {!blank && !at && (!group || Boolean(folded)) && <MarkedPart arrangement={arrangement} track={track} pxPerTick={pxPerTick} laneHeight={laneHeight} shares={shares} faulted={faulted} />}
            </div>
            {takesHeight > 0 && <TakesView arrangement={arrangement} track={track} pxPerTick={pxPerTick} sight={sight} />}
            {visibleAutomation && <AutomationLaneView arrangement={arrangement} track={track} lane={visibleAutomation} pxPerTick={pxPerTick} />}
            {!at && !blank && <div className="arrangement-lane__resize" role="separator" aria-orientation="horizontal" aria-label={`Resize ${track.name ?? track.ref} lane`} tabIndex={0} style={{ top: laneHeight - 7 }} onDoubleClick={() => useTrackLaneViewStore.getState().fitLane(trackId)} onPointerDown={(event) => { if (event.button !== 0) return; event.stopPropagation(); const startY = event.clientY; const before = laneHeight; const all = event.altKey; const ids = (useArrangementStore.getState().arrangement ?? arrangement).tracks.map((item) => item.id ?? item.ref); const cleanup = ownPointerGesture(event.pointerId, { move(move) { const next = before + move.clientY - startY; const view = useTrackLaneViewStore.getState(); if (all) view.setAllLaneHeights(ids, next); else view.setLaneHeight(trackId, next); }, commit() { cleanup(); }, abort() { const view = useTrackLaneViewStore.getState(); if (all) view.setAllLaneHeights(ids, before); else view.setLaneHeight(trackId, before); cleanup(); } }); try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Window listeners own completion. */ } }} />}
        </div>
    );
}, sameTrackLaneProps);
