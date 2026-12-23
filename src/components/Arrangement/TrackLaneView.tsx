import { useCallback, useEffect, useMemo, useState, type CSSProperties, type DragEvent } from 'react';
import { HINTS } from '../../hints';
import type { Arrangement, ArrangementTrack } from '../../song/types';
import { dropSoundOnTrack, songTakesSounds, useArrangementStore } from '../../store/arrangementStore';
import { growPitchRange, initialPitchRange, useTrackLaneViewStore } from '../../store/trackLaneViewStore';
import { shownPhrase, useInk } from '../../song/ink';
import type { OpenLane } from '../../song/beginSong';
import { ClipView } from './ClipView';
import { EmptyTimeline } from './EmptyTimeline';
import { InkView } from './InkView';
import { TrackHeader } from './TrackHeader';
import { Hint } from '@openjammer/oj-ui';
import { gridTicks, snapTimeline, useEditingContextStore } from '../../store/editingContextStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { PianoRollLane, applyPianoRollQuantize, auditionPianoRollNote, shouldAutoDetectDrums } from '../PianoRoll';
import { AutomationLaneView, AUTOMATION_LANE_HEIGHT } from './AutomationLaneView';
import { RecordGhost } from './RecordGhost';
import { timebase } from '../../song/time';
import { ownPointerGesture } from './pointerGestureLifetime';
import { useCoreLive } from '../../core/coreLiveStore';
import { InstrumentLoader } from '../../audio/instrumentCatalog';
import { trackTint } from './trackTint';
import { BLOB_DRAG_TYPE } from '../../core/nodeKeys';

export function TrackLaneView({ track, arrangement, pxPerTick, visibleStartTick, visibleEndTick, index = 0, blank = false, lane, keys }: {
    track: ArrangementTrack;
    arrangement: Arrangement;
    pxPerTick: number;
    visibleStartTick: number;
    visibleEndTick: number;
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
    const laneHeight = useTrackLaneViewStore((state) => state.laneHeights[trackId] ?? 72);
    const rememberedRange = useTrackLaneViewStore((state) => state.pitchRanges[trackId]);
    const rememberPitchRange = useTrackLaneViewStore((state) => state.rememberPitchRange);
    const selectedClipIds = useEditingContextStore((state) => state.viewports.arrangement.selection.clipIds);
    const selectedTrackIds = useEditingContextStore((state) => state.viewports.arrangement.selection.trackIds);
    const selectedNoteIds = useEditingContextStore((state) => state.viewports.arrangement.selection.noteIds);
    const dragActive = useEditingContextStore((state) => state.dragActive);
    const activeClipDragIds = useEditingContextStore((state) => state.activeClipDragIds);
    const dropTargetId = useEditingContextStore((state) => state.clipDragPreview?.hoveredTrackId ?? null);
    const dropLocked = useEditingContextStore((state) => state.clipDragPreview?.locked === true);
    const expandedClipId = useTrackLaneViewStore((state) => state.expandedPianoRolls[trackId]);
    // Stable identity: `PianoRoll` memoizes its binding set on `onClose`, so a fresh
    // closure here would unregister and re-register the whole set on every render.
    const closeInlineRoll = useCallback(() => useTrackLaneViewStore.getState().closePianoRoll(trackId), [trackId]);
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
    const voiceNode = arrangement.graph.nodes.find((node) => node.ref === track.ref);
    const instrument = voiceNode?.data?.instrumentId;
    const clips = track.clips.filter((clip) => (dragActive && clip.id !== undefined && activeClipDragIds.includes(clip.id)) || (clip.startTick + clip.lengthTick >= visibleStartTick && clip.startTick <= visibleEndTick));
    const [drumMode, setDrumMode] = useState<boolean | undefined>(undefined);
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
    const expandedNotes = expandedClipId ? (() => {
        const clip = track.clips.find((item) => item.id === expandedClipId);
        const clipSource = clip && arrangement.sources?.[clip.sourceId];
        return clipSource?.kind === 'midi' ? clipSource.notes : [];
    })() : [];
    /*
     * The inline roll gets the SAME kit signals the full roll gets. It used to
     * call `shouldAutoDetectDrums(expandedNotes)` bare while `PianoRoll` OR'd in
     * the instrument's percussion category first — so the roll a player meets
     * first was deciding on the weakest evidence in the system.
     */
    const effectiveDrumMode = drumMode ?? shouldAutoDetectDrums(expandedNotes, {
        instrumentIsPercussion: typeof instrument === 'string'
            && InstrumentLoader.getDefinition(instrument)?.category === 'percussion',
        trackName: track.name,
        instrumentId: typeof instrument === 'string' ? instrument : undefined,
        ppq: arrangement.ppq,
    });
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
        <div className={`arrangement-track${visibleAutomation ? ' has-automation' : ''}${selectedTrackIds.includes(trackId) ? ' is-selected' : ''}${expandedClipId ? ' has-lane-menu' : ''}${dropTargetId === trackId ? (dropLocked ? ' is-drop-invalid' : ' is-drop-target') : soundOver ? ' is-drop-target' : ''}${index % 2 === 1 ? ' is-odd' : ''}${dimmed ? ' is-dimmed' : ''}`} data-track-id={trackId} role="listitem" aria-label={track.name ?? track.ref} style={{ height: laneHeight + (visibleAutomation ? AUTOMATION_LANE_HEIGHT : 0), gridTemplateRows: visibleAutomation ? `${laneHeight}px ${AUTOMATION_LANE_HEIGHT}px` : `${laneHeight}px`, '--track-tint': tint } as CSSProperties}>
            <TrackHeader track={track} arrangement={arrangement} laneHeight={laneHeight} automationLaneId={visibleAutomation?.id} blank={blank}>
                {expandedClipId && <div className="arrangement-track__lane-menu">
                    {/*
                     * The roll resolves `undefined` to auto-detection, so the menu has
                     * to resolve it the SAME way. Reading the raw override here made
                     * the label say "Pitched notes" over a lane full of drum diamonds
                     * — chrome that contradicts the thing it labels.
                     */}
                    <span>{effectiveDrumMode ? 'Drum rows' : 'Pitched notes'}</span>
                    <button type="button" aria-pressed={effectiveDrumMode} onClick={() => setDrumMode(!effectiveDrumMode)}>Drums</button>
                    <Hint {...HINTS.laneQuantize}><button className="arrangement-lane-menu__quantize" type="button" disabled={!selectedNoteIds.length} onClick={() => applyPianoRollQuantize(selectedNoteIds, 'arrangement')}>Quantize</button></Hint>
                    <button type="button" aria-pressed={useEditingContextStore.getState().stepEntry.trackId === trackId} onClick={() => {
                        const editing = useEditingContextStore.getState();
                        editing.setStepEntry({ trackId: editing.stepEntry.trackId === trackId ? null : trackId, positionTick: arrangement.tracks.find((item) => (item.id ?? item.ref) === trackId)?.clips.find((clip) => clip.id === expandedClipId)?.startTick ?? 0 });
                    }}>Step</button>
                    <button className="arrangement-lane-menu__close" type="button" aria-label="Close piano roll" onClick={() => useTrackLaneViewStore.getState().closePianoRoll(trackId)}>⌃</button>
                </div>}
            </TrackHeader>
            <div className={`arrangement-lane${track.mute ? ' is-muted' : ''}${expandedClipId ? ' has-piano-roll' : ''}`} style={{ height: laneHeight }} role="list" onPointerEnter={() => useEditingContextStore.setState({ enteredTrackId: trackId })} onDragOver={(event) => { if (!takesSound(event)) return; event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; if (!soundOver) setSoundOver(true); }} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setSoundOver(false); }} onDrop={dropSound}>
                {expandedClipId ? <PianoRollLane trackId={trackId} clipId={expandedClipId} pxPerTick={pxPerTick} leftTick={visibleStartTick} height={220} drumMode={drumMode} onDrumModeChange={setDrumMode} onClose={closeInlineRoll} onOpenSurface={() => {
                    const arrangementViewport = useEditingContextStore.getState().viewports.arrangement;
                    useEditingContextStore.getState().setViewport('pianoroll', { pxPerTick: arrangementViewport.pxPerTick, leftTick: arrangementViewport.leftTick });
                    useEditingContextStore.getState().setSelection('pianoroll', { clipIds: [expandedClipId] });
                    useUiViewStore.getState().openPianoRoll(expandedClipId);
                }} onQuantize={applyPianoRollQuantize} onAudition={(pitch, velocity, phase, token) => auditionPianoRollNote(track.ref, pitch, velocity, phase, token)} /> : clips.map((clip) => {
                    const source = arrangement.sources?.[clip.sourceId];
                    const takeCount = track.clips.filter((item) => item.startTick < clip.startTick + clip.lengthTick && clip.startTick < item.startTick + item.lengthTick && (item.layerIndex !== undefined || clip.layerIndex !== undefined)).length;
                    return source && clip.id ? <ClipView key={clip.id} clip={clip} source={source} trackName={track.name ?? track.ref} trackId={trackId} range={range} pxPerTick={pxPerTick} laneHeight={laneHeight} timebase={timebase(arrangement)} selected={selectedClipIds.includes(clip.id)} faulted={faulted} takeCount={takeCount} onDoubleClick={source.kind === 'midi' ? () => useTrackLaneViewStore.getState().togglePianoRoll(trackId, clip.id!) : undefined} onSelect={(event, phase) => {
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
                {phrase && !expandedClipId && <InkView key={phrase.id} phrase={phrase} on={blank ? lane! : trackId} track={track} pxPerTick={pxPerTick} ticksPerBar={timebase(arrangement).ticksPerBar} laneHeight={laneHeight} range={range} />}
                {!expandedClipId && isRecording && armed && binding && recordStartTick !== null && <RecordGhost node={binding.node} startTick={ghostStart} endTick={ghostEnd} pxPerTick={pxPerTick} laneHeight={laneHeight} notes={ghostNotes} pitchRange={range} />}
            </div>
            {visibleAutomation && <AutomationLaneView arrangement={arrangement} track={track} lane={visibleAutomation} pxPerTick={pxPerTick} />}
            <div className="arrangement-lane__resize" role="separator" aria-orientation="horizontal" aria-label={`Resize ${track.name ?? track.ref} lane`} tabIndex={0} style={{ top: laneHeight - 5 }} onDoubleClick={() => { const view = useTrackLaneViewStore.getState(); view.setLaneHeight(trackId, view.expandedPianoRolls[trackId] ? 220 : 72); }} onPointerDown={(event) => { if (event.button !== 0) return; event.stopPropagation(); const startY = event.clientY; const before = laneHeight; const all = event.altKey; const ids = arrangement.tracks.map((item) => item.id ?? item.ref); const cleanup = ownPointerGesture(event.pointerId, { move(move) { const next = before + move.clientY - startY; const view = useTrackLaneViewStore.getState(); if (all) view.setAllLaneHeights(ids, next); else view.setLaneHeight(trackId, next); }, commit() { cleanup(); }, abort() { const view = useTrackLaneViewStore.getState(); if (all) view.setAllLaneHeights(ids, before); else view.setLaneHeight(trackId, before); cleanup(); } }); try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Window listeners own completion. */ } }} />
        </div>
    );
}
