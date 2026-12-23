import { useEffect, useMemo, useState, type CSSProperties, type DragEvent } from 'react';
import type { Arrangement, ArrangementTrack } from '../../song/types';
import { dropSoundOnTrack, songTakesSounds, useArrangementStore } from '../../store/arrangementStore';
import { growPitchRange, initialPitchRange, LANE_HEIGHT, useTrackLaneViewStore } from '../../store/trackLaneViewStore';
import { shownPhrase, useInk } from '../../song/ink';
import type { OpenLane } from '../../song/beginSong';
import { ClipView } from './ClipView';
import { EmptyTimeline } from './EmptyTimeline';
import { InkView } from './InkView';
import { TrackHeader } from './TrackHeader';
import { gridTicks, snapTimeline, useEditingContextStore } from '../../store/editingContextStore';
import { betweenPitches, fitPitches, KeyBed, openingPitches, PianoRoll, playsDrums, VELOCITY_HEIGHT } from '../PianoRoll';
import { AutomationLaneView, AUTOMATION_LANE_HEIGHT } from './AutomationLaneView';
import { RecordGhost } from './RecordGhost';
import { timebase } from '../../song/time';
import { ownPointerGesture } from './pointerGestureLifetime';
import { useCoreLive } from '../../core/coreLiveStore';
import { trackTint } from './trackTint';
import { CLIP_NAME_HEIGHT, pitchRows } from './geometry';
import { BLOB_DRAG_TYPE } from '../../core/nodeKeys';

export function TrackLaneView({ track, arrangement, pxPerTick, visibleStartTick, visibleEndTick, laneHeight, openHeight, index = 0, blank = false, lane, keys }: {
    track: ArrangementTrack;
    arrangement: Arrangement;
    pxPerTick: number;
    visibleStartTick: number;
    visibleEndTick: number;
    /** What it has now, and what it has with a clip open. */
    laneHeight: number;
    openHeight: number;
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
    /** The keyboard whose playing is kept in this lane. */
    keys?: string;
}) {
    const trackId = track.id ?? track.ref;
    const rememberedRange = useTrackLaneViewStore((state) => state.pitchRanges[trackId]);
    const rememberPitchRange = useTrackLaneViewStore((state) => state.rememberPitchRange);
    const selectedClipIds = useEditingContextStore((state) => state.viewports.arrangement.selection.clipIds);
    const selectedTrackIds = useEditingContextStore((state) => state.viewports.arrangement.selection.trackIds);
    const dragActive = useEditingContextStore((state) => state.dragActive);
    const activeClipDragIds = useEditingContextStore((state) => state.activeClipDragIds);
    const dropTargetId = useEditingContextStore((state) => state.clipDragPreview?.hoveredTrackId ?? null);
    const dropLocked = useEditingContextStore((state) => state.clipDragPreview?.locked === true);
    const open = useTrackLaneViewStore((state) => state.openLanes[trackId]);
    const isInside = useTrackLaneViewStore((state) => state.inside?.trackId === trackId);
    const visibleAutomationId = useTrackLaneViewStore((state) => state.automationLaneByTrack[trackId]);
    const visibleAutomation = (track.automation ?? []).find((lane) => lane.id === visibleAutomationId);
    const armed = useArrangementStore((state) => state.armedTrackIds.includes(trackId));
    const isRecording = useArrangementStore((state) => state.isRecording);
    const recordStartTick = useArrangementStore((state) => state.recordStartTick);
    const ghostNotes = useArrangementStore((state) => state.ghostNotes);
    const binding = useArrangementStore((state) => state.recordingBindings.find((item) => item.trackId === trackId));
    const sourceNotes = useMemo(() => track.clips.flatMap((clip) => {
        const source = arrangement.sources?.[clip.sourceId];
        return source?.kind === 'midi' ? source.notes : [];
    }), [arrangement.sources, track.clips]);
    const phrase = useInk((state) => (keys ? shownPhrase(state, [keys]) : null));
    const drawn = phrase ? [...sourceNotes, ...phrase.notes] : sourceNotes;
    const min = drawn.reduce((value, note) => Math.min(value, note.pitch), Infinity);
    const max = drawn.reduce((value, note) => Math.max(value, note.pitch), -Infinity);
    const range = rememberedRange ? growPitchRange(rememberedRange, min, max) : initialPitchRange(min, max);
    useEffect(() => rememberPitchRange(trackId, range), [rememberPitchRange, trackId, range]);
    const clips = track.clips.filter((clip) => (dragActive && clip.id !== undefined && activeClipDragIds.includes(clip.id)) || (clip.startTick + clip.lengthTick >= visibleStartTick && clip.startTick <= visibleEndTick));
    const tint = trackTint(track);
    /*
     * Soloed elsewhere: every lane that is NOT the one you are hearing drops to
     * 55%. The eye should be able to answer "what am I listening to" without
     * reading a single S button.
     */
    const dimmed = !track.solo && arrangement.tracks.some((item) => item.solo === true);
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
    const look = openSource?.kind === 'midi' ? fitPitches(open!.pitches ?? openingPitches(openSource.notes, room, drums), room, drums) : range;
    const pitches = betweenPitches(range, look, at);
    const below = 4 + (VELOCITY_HEIGHT - 4) * at;
    const height = laneHeight - 8;
    const { top, row } = pitchRows(pitches, height, { below });
    // Once there, the view is the hand's: a note put in higher up does not move the others.
    const settled = isInside && at === 1 && !open?.pitches;
    useEffect(() => { if (settled) useTrackLaneViewStore.getState().lookInside({ pitches: look }); }, [settled, look]);
    const held = phrase?.notes.filter((note) => note.down).map((note) => note.pitch) ?? [];
    /*
     * A sound dropped on the lane (a row of the library, or files from the
     * computer) goes into the song as a clip where it lands, on
     * the grid; several files one after the other. Each is one step of undo.
     */
    const [soundOver, setSoundOver] = useState(false);
    const takesSound = (event: DragEvent) => songTakesSounds() && (event.dataTransfer.types.includes(BLOB_DRAG_TYPE) || event.dataTransfer.types.includes('Files'));
    const dropSound = (event: DragEvent<HTMLDivElement>) => {
        if (!takesSound(event)) return;
        event.preventDefault();
        setSoundOver(false);
        const raw = (event.clientX - event.currentTarget.getBoundingClientRect().left) / pxPerTick;
        const context = useEditingContextStore.getState();
        const tb = timebase(arrangement);
        const at = Math.max(0, Math.round(snapTimeline({ rawTick: raw, gridUnitTicks: gridTicks(context.gridUnit, tb.ticksPerBeat, tb.ticksPerBar, pxPerTick), anchorTicks: [], pxPerTick, mode: context.snapMode, invert: event.ctrlKey || event.metaKey, target: 'grid' }).tick));
        const blob = event.dataTransfer.getData(BLOB_DRAG_TYPE);
        const drops: Array<{ blob: string } | { file: File }> = blob ? [{ blob }] : [...event.dataTransfer.files].map((file) => ({ file }));
        void (async () => {
            let tick = at;
            const made: string[] = [];
            for (const what of drops) {
                const result = await dropSoundOnTrack(trackId, tick, what);
                if (result === null) continue;
                if (typeof result === 'string') {
                    useArrangementStore.setState({ transportError: result });
                    continue;
                }
                made.push(result.clipId);
                tick = result.endTick;
            }
            if (made.length) useEditingContextStore.getState().setSelection('arrangement', { clipIds: made });
        })();
    };
    const punch = arrangement.locations?.find((location) => location.kind === 'punch' && location.endTick !== undefined);
    const ghostStart = Math.max(recordStartTick ?? 0, punch?.startTick ?? 0);
    const ghostEnd = punch?.endTick ?? Number.POSITIVE_INFINITY;
    return (
        <div className={`arrangement-track${visibleAutomation ? ' has-automation' : ''}${selectedTrackIds.includes(trackId) ? ' is-selected' : ''}${at ? ' is-open' : ''}${dropTargetId === trackId ? (dropLocked ? ' is-drop-invalid' : ' is-drop-target') : soundOver ? ' is-drop-target' : ''}${index % 2 === 1 ? ' is-odd' : ''}${dimmed ? ' is-dimmed' : ''}`} data-track-id={trackId} role="listitem" aria-label={track.name ?? track.ref} style={{ height: laneHeight + (visibleAutomation ? AUTOMATION_LANE_HEIGHT : 0), gridTemplateRows: visibleAutomation ? `${laneHeight}px ${AUTOMATION_LANE_HEIGHT}px` : `${laneHeight}px`, '--track-tint': tint, '--open': at } as CSSProperties}>
            <TrackHeader track={track} arrangement={arrangement} laneHeight={laneHeight} automationLaneId={visibleAutomation?.id} blank={blank}>
                {at > 0 && <KeyBed trackRef={track.ref} pitches={pitches} top={4 + top} row={row} height={height - top - below} drums={drums} at={at} held={held} />}
            </TrackHeader>
            <div className={`arrangement-lane${track.mute ? ' is-muted' : ''}`} style={{ height: laneHeight }} role="list" onPointerEnter={() => useEditingContextStore.setState({ enteredTrackId: trackId })} onDragOver={(event) => { if (!takesSound(event)) return; event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; if (!soundOver) setSoundOver(true); }} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setSoundOver(false); }} onDrop={dropSound}>
                {openSource?.kind === 'midi' && <div role="listitem" className="arrangement-lane__open">
                    <PianoRoll
                        key={openClip!.id} arrangement={arrangement} track={track} clip={openClip as typeof openClip & { id: string }} source={openSource} pxPerTick={pxPerTick}
                        height={height} top={top} row={row} pitches={pitches} drums={drums} at={at} active={isInside} visibleStartTick={visibleStartTick} visibleEndTick={visibleEndTick}
                    />
                </div>}
                {clips.map((clip) => {
                    if (openSource && clip === openClip) return null;
                    const source = arrangement.sources?.[clip.sourceId];
                    const takeCount = track.clips.filter((item) => item.startTick < clip.startTick + clip.lengthTick && clip.startTick < item.startTick + item.lengthTick && (item.layerIndex !== undefined || clip.layerIndex !== undefined)).length;
                    return source && clip.id ? <ClipView key={clip.id} clip={clip} source={source} trackName={track.name ?? track.ref} trackId={trackId} range={pitches} below={below} beside={at > 0} pxPerTick={pxPerTick} laneHeight={laneHeight} timebase={timebase(arrangement)} selected={selectedClipIds.includes(clip.id)} faulted={faulted} takeCount={takeCount} onEnter={source.kind === 'midi' ? (atTick) => useTrackLaneViewStore.getState().enterClip(trackId, clip.id!, atTick) : at > 0 ? () => useTrackLaneViewStore.getState().leaveClip() : undefined} onSelect={(event, phase) => {
                        event.stopPropagation();
                        const context = useEditingContextStore.getState();
                        if (phase === 'press') context.beginSelectionOp('arrangement');
                        const current = context.viewports.arrangement.selection.clipIds;
                        const primary = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey;
                        const extend = event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
                        if (primary && phase === 'press') {
                            context.setSelection('arrangement', { clipIds: current.includes(clip.id!) ? current.filter((id) => id !== clip.id) : [...current, clip.id!] });
                        } else if (extend && phase === 'press') {
                            const selected = arrangement.tracks.flatMap((item) => item.clips).filter((item) => item.id !== undefined && current.includes(item.id));
                            const from = selected.length ? Math.min(...selected.map((item) => item.startTick)) : clip.startTick;
                            const to = Math.max(clip.startTick + clip.lengthTick, ...(selected.map((item) => item.startTick + item.lengthTick)));
                            const ids = arrangement.tracks.flatMap((item) => item.clips).filter((item) => item.startTick < to && item.startTick + item.lengthTick > Math.min(from, clip.startTick)).map((item) => item.id!);
                            context.setSelection('arrangement', { clipIds: [...new Set([...current, ...ids])] });
                        } else if (!primary && !extend && ((phase === 'press' && !current.includes(clip.id!)) || phase === 'release')) {
                            context.setSelection('arrangement', { clipIds: [clip.id!] });
                        }
                        if (phase === 'release') context.commitSelectionOp('arrangement');
                    }} /> : null;
                })}
                {blank && <EmptyTimeline lane={lane} pxPerTick={pxPerTick} ticksPerBar={timebase(arrangement).ticksPerBar} />}
                {phrase && <InkView key={phrase.id} phrase={phrase} on={blank ? lane! : trackId} track={track} pxPerTick={pxPerTick} ticksPerBar={timebase(arrangement).ticksPerBar} laneHeight={laneHeight} pitches={pitches} below={below} inside={at > 0} />}
                {isRecording && armed && binding && recordStartTick !== null && <RecordGhost node={binding.node} startTick={ghostStart} endTick={ghostEnd} pxPerTick={pxPerTick} laneHeight={laneHeight} notes={ghostNotes} pitchRange={pitches} below={below} />}
            </div>
            {visibleAutomation && <AutomationLaneView arrangement={arrangement} track={track} lane={visibleAutomation} pxPerTick={pxPerTick} />}
            {!at && <div className="arrangement-lane__resize" role="separator" aria-orientation="horizontal" aria-label={`Resize ${track.name ?? track.ref} lane`} tabIndex={0} style={{ top: laneHeight - 5 }} onDoubleClick={() => useTrackLaneViewStore.getState().setLaneHeight(trackId, LANE_HEIGHT)} onPointerDown={(event) => { if (event.button !== 0) return; event.stopPropagation(); const startY = event.clientY; const before = laneHeight; const all = event.altKey; const ids = arrangement.tracks.map((item) => item.id ?? item.ref); const cleanup = ownPointerGesture(event.pointerId, { move(move) { const next = before + move.clientY - startY; const view = useTrackLaneViewStore.getState(); if (all) view.setAllLaneHeights(ids, next); else view.setLaneHeight(trackId, next); }, commit() { cleanup(); }, abort() { const view = useTrackLaneViewStore.getState(); if (all) view.setAllLaneHeights(ids, before); else view.setLaneHeight(trackId, before); cleanup(); } }); try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Window listeners own completion. */ } }} />}
        </div>
    );
}
