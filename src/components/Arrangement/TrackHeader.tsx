import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Hint, LaneButton } from '@openjammer/oj-ui';
import type { Arrangement, ArrangementTrack } from '../../song/types';
import { outputStageRefs } from '../../song/automation';
import { trackRecordInput, trackRecordKind } from '../../song/recording';
import { trackIsBound } from '../../song/trackBinding';
import { inWebCore } from '../../core/coreSwitch';
import { songId } from '../../core/coreSongNotes';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { useGraphStore } from '../../store/graphStore';
import { useTrackLaneViewStore } from '../../store/trackLaneViewStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { ownPointerGesture, POINTER_DRAG_THRESHOLD_PX } from './pointerGestureLifetime';
import { registerTimelineLevelWriter } from './timelineSignalLevels';
import { trackTintHex, UNSET_SWATCH_HEX } from './trackTint';

const idOf = (track: ArrangementTrack): string => track.id ?? track.ref;

/** A press on the header chooses the track: Ctrl adds or takes away, Shift takes all up to it. */
function choose(event: React.PointerEvent, arrangement: Arrangement, trackId: string): void {
    const context = useEditingContextStore.getState();
    const current = context.viewports.arrangement.selection.trackIds;
    const ids = arrangement.tracks.map(idOf);
    if (event.ctrlKey || event.metaKey) context.setSelection('arrangement', { trackIds: current.includes(trackId) ? current.filter((id) => id !== trackId) : [...current, trackId] });
    else if (event.shiftKey) {
        const here = ids.indexOf(trackId);
        const anchor = current.map((id) => ids.indexOf(id)).filter((index) => index >= 0).at(-1) ?? here;
        context.setSelection('arrangement', { trackIds: ids.slice(Math.min(anchor, here), Math.max(anchor, here) + 1) });
    } else context.setSelection('arrangement', { trackIds: [trackId] });
}

/** Carry a track up or down: it goes with the hand, and the others make room where it would land. */
function carry(event: React.PointerEvent<HTMLElement>, trackId: string): void {
    const row = event.currentTarget.closest<HTMLElement>('[data-track-id]');
    const rows = row?.parentElement ? [...row.parentElement.querySelectorAll<HTMLElement>(':scope > [data-track-id]')] : [];
    const from = row ? rows.indexOf(row) : -1;
    if (!row || from < 0) return;
    const places = rows.map((item) => item.getBoundingClientRect());
    const own = places[from]!;
    const startY = event.clientY;
    const { currentTarget: name, pointerId } = event;
    let to = from;
    let active = false;
    const put = () => {
        cleanup();
        for (const item of rows) item.style.transform = '';
        row.classList.remove('is-carried');
        row.parentElement?.classList.remove('is-sorting');
    };
    const cleanup = ownPointerGesture(pointerId, {
        move(native) {
            const by = native.clientY - startY;
            if (!active) {
                if (Math.abs(by) < POINTER_DRAG_THRESHOLD_PX) return;
                active = true;
                // Only now: a pointer taken on the press would take the double click from the name.
                try { name.setPointerCapture(pointerId); } catch { /* Window listeners own completion. */ }
                row.classList.add('is-carried');
                row.parentElement?.classList.add('is-sorting');
            }
            const middle = own.top + own.height / 2 + by;
            to = places.filter((place, index) => index !== from && place.top + place.height / 2 < middle).length;
            rows.forEach((item, index) => {
                const makesRoom = index > from && index <= to ? -own.height : index < from && index >= to ? own.height : 0;
                item.style.transform = item === row ? `translateY(${by}px)` : makesRoom ? `translateY(${makesRoom}px)` : '';
            });
        },
        commit() {
            put();
            const target = rows[to]?.dataset.trackId;
            const index = useArrangementStore.getState().arrangement?.tracks.findIndex((item) => idOf(item) === target) ?? -1;
            if (active && to !== from && index >= 0) useArrangementStore.getState().apply({ kind: 'moveTrack', trackId, index });
        },
        abort: put,
    });
}

/**
 * What stands left of a lane: the name of its instrument. The strip on its edge
 * is the track's colour, and fills with its sound; press it for another colour.
 * Mute, solo, arm and automation come when the hand does, and stay while they
 * are on. Carry the header up or down to move the track.
 */
export function TrackHeader({ track, arrangement, laneHeight, automationLaneId, blank = false, children }: {
    track: ArrangementTrack;
    arrangement: Arrangement;
    laneHeight: number;
    automationLaneId: string | undefined;
    /** Before there is a song: only a name. */
    blank?: boolean;
    children?: ReactNode;
}) {
    const trackId = idOf(track);
    const name = track.name ?? track.ref;
    const armed = useArrangementStore((state) => state.armedTrackIds.includes(trackId));
    const isRecording = useArrangementStore((state) => state.isRecording);
    const [draft, setDraft] = useState<string | null>(null);
    const headerRef = useRef<HTMLDivElement>(null);
    const levelRef = useRef<HTMLSpanElement>(null);
    // Straight onto the element: a rolling song renders nothing here.
    useEffect(() => registerTimelineLevelWriter((levels) => { if (levelRef.current) levelRef.current.style.transform = `scaleY(${Math.max(0, Math.min(1, levels.get(track.ref) ?? 0))})`; }), [track.ref]);
    // The colour dialog opens on a plain hex, taken from what is painted at the moment it opens.
    const [swatchHex, setSwatchHex] = useState(UNSET_SWATCH_HEX);
    const resolveSwatch = useCallback(() => setSwatchHex(trackTintHex(track, headerRef.current)), [track]);

    const bound = blank || trackIsBound(arrangement, track);
    const recordKind = trackRecordKind(arrangement, track);
    const canArm = !(recordKind === 'audio' && inWebCore() && !armed);

    const rename = () => {
        const next = draft?.trim();
        if (next && next !== name) useArrangementStore.getState().apply({ kind: 'setTrackName', trackId, name: next });
        setDraft(null);
    };
    const toggleAutomation = () => {
        const view = useTrackLaneViewStore.getState();
        if (automationLaneId) return view.showAutomationLane(trackId, null);
        const existing = track.automation?.[0];
        if (existing?.id) return view.showAutomationLane(trackId, existing.id);
        const store = useArrangementStore.getState();
        const laneId = store.mintId('lane');
        store.apply({ kind: 'addAutomationLane', trackId, index: 0, lane: { id: laneId, ref: outputStageRefs(track).gain, param: 0, points: [] } });
        view.showAutomationLane(trackId, laneId);
    };

    return (
        <div
            ref={headerRef}
            className={`arrangement-track__header${laneHeight < 56 ? ' is-short' : ''}${blank ? ' is-blank' : ''}`}
            onPointerDown={(event) => {
                if (blank) return;
                choose(event, arrangement, trackId);
                if (event.button !== 0 || (event.target as HTMLElement).closest('button, input')) return;
                carry(event, trackId);
            }}
        >
            <span className="arrangement-track__stripe">
                <span ref={levelRef} className="arrangement-track__level" aria-hidden="true" />
                {!blank && <input type="color" aria-label={`Colour for ${name}`} value={swatchHex} onPointerDown={resolveSwatch} onFocus={resolveSwatch} onChange={(event) => useArrangementStore.getState().apply({ kind: 'setTrackColor', trackId, color: event.target.value })} />}
            </span>
            {draft !== null
                ? <input className="arrangement-track__rename" aria-label={`Rename ${name}`} autoFocus value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') rename(); else if (event.key === 'Escape') setDraft(null); }} onBlur={rename} />
                : <span className="arrangement-track__name" onDoubleClick={() => { if (!blank) setDraft(name); }}>{name}</span>}
            {!blank && <div className="arrangement-track__controls">
                {bound ? (
                    <>
                        <LaneButton tone="mute" aria-label={`Mute ${name}`} aria-pressed={track.mute === true} onClick={() => useArrangementStore.getState().apply({ kind: 'setTrackMute', trackId, mute: !track.mute })}>M</LaneButton>
                        <LaneButton tone="solo" aria-label={`Solo ${name}`} aria-pressed={track.solo === true} onClick={() => useArrangementStore.getState().apply({ kind: 'setTrackSolo', trackId, solo: !track.solo })}>S</LaneButton>
                    </>
                ) : (
                    // It plays nothing until the canvas wires its card to an instrument.
                    <Hint hint="No instrument yet" explain="Press to go to its card on the canvas and wire it to one."><button className="arrangement-track__unbound" type="button" aria-pressed="true" aria-label={`Choose an instrument for ${name}`} onClick={() => { useGraphStore.getState().selectNode(songId(trackId)); useUiViewStore.getState().setSurface('canvas'); }}>Choose instrument</button></Hint>
                )}
                {canArm && <Hint hint={`${recordKind === 'audio' ? 'Audio input' : 'MIDI input'}: ${trackRecordInput(arrangement, track)}`}><LaneButton className={`arrangement-arm${isRecording && armed ? ' is-recording' : ''}`} aria-label={`${armed ? 'Disarm' : 'Arm'} ${name} for ${recordKind === 'audio' ? 'audio' : 'MIDI'} recording`} aria-pressed={armed} onClick={() => useArrangementStore.getState().armTrack(trackId, !armed)}><span aria-hidden="true">●</span></LaneButton></Hint>}
                {bound && <LaneButton aria-label={`${automationLaneId ? 'Hide' : 'Show'} automation for ${name}`} aria-pressed={Boolean(automationLaneId)} onClick={toggleAutomation}>A</LaneButton>}
            </div>}
            {children}
        </div>
    );
}
