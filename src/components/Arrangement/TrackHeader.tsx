import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Hint, IconChevronRight, Knob, LaneButton } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import type { Arrangement, ArrangementTrack } from '../../song/types';
import { outputStageRefs, TRACK_GAIN_MAX_DB, TRACK_GAIN_MIN_DB } from '../../song/automation';
import { trackRecordInput, trackRecordKind } from '../../song/recording';
import { trackIsBound } from '../../song/trackBinding';
import { songId } from '../../core/coreSongNotes';
import { renameTrack } from '../../core/names';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { useGraphStore } from '../../store/graphStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { NameField } from '../Nodes/NameField';
import { nameTrack, useNaming } from '../Nodes/naming';
import { carryLane, type Pull } from './carryLane';
import { CompareButton } from './CompareButton';
import { fold } from './groupLanes';
import { useSongValue } from '../Nodes/useSongValue';
import { holdLevel, placeOfDb, placeOfGain, sayDb, sayPan, setLevel } from './laneLevel';
import { holdSend, placeOfSend, setSend, useSending } from './sending';
import { ownPointerGesture, POINTER_DRAG_THRESHOLD_PX } from './pointerGestureLifetime';
import { registerTimelineLevelWriter } from './timelineSignalLevels';
import { trackTint, trackTintHex, UNSET_SWATCH_HEX } from './trackTint';

const idOf = (track: ArrangementTrack): string => track.id ?? track.ref;

/** A knob this near to the middle stands in it. */
const MIDDLE = 0.04;

/** A press on the header chooses the track: Ctrl adds or takes away, Shift takes all up to it. */
function choose(event: ReactPointerEvent, arrangement: Arrangement, trackId: string): void {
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

/**
 * What stands left of a lane: the name of its instrument, on the track's
 * colour. The colour reaches as far as the track is loud, and what it plays
 * runs along inside it. Pull the header sideways for its level, up or down for
 * its place, or onto another to go together with it. Mute, solo and where it stands between left and right come when
 * the hand does, and stay while they are on. While the lane of an effect that tracks share is chosen, the
 * colour is that lane's, and reaches as far as how much of the track goes there (`sending.ts`); the rest is in the ring of tools
 * (`laneTools.tsx`). The strip on its edge is pressed for another colour.
 */
export function TrackHeader({ track, arrangement, laneHeight, blank = false, silent = track.mute === true, folded, children }: {
    track: ArrangementTrack;
    arrangement: Arrangement;
    laneHeight: number;
    /** Before there is a song: only a name. */
    blank?: boolean;
    /** It is not heard: it is muted, or a group it is in is. */
    silent?: boolean;
    /** Of a group: how far its lanes are folded into it, 0 to 1. */
    folded?: number;
    children?: ReactNode;
}) {
    const trackId = idOf(track);
    const name = track.name ?? track.ref;
    // Where the song has it, when a line below the track moves it.
    const gainDb = useSongValue(outputStageRefs(track).gain) ?? track.gainDb ?? 0;
    const pan = track.pan ?? 0;
    const armed = useArrangementStore((state) => state.armedTrackIds.includes(trackId));
    const isRecording = useArrangementStore((state) => state.isRecording);
    const naming = useNaming((state) => state.trackId === trackId);
    /** What the hand turns: its value stands beside the name meanwhile. */
    const [turned, setTurned] = useState<'level' | 'pan' | null>(null);
    const headerRef = useRef<HTMLDivElement>(null);
    const faderRef = useRef<HTMLDivElement>(null);
    const soundRef = useRef<HTMLSpanElement>(null);
    // Straight onto the element: a rolling song renders nothing here.
    useEffect(() => registerTimelineLevelWriter((levels) => {
        const peak = levels.get(track.ref) ?? 0;
        if (soundRef.current) soundRef.current.style.transform = `scaleX(${placeOfGain(peak)})`;
        faderRef.current?.classList.toggle('is-clipping', peak >= 1);
    }), [track.ref]);
    // The colour dialog opens on a plain hex, taken from what is painted at the moment it opens.
    const [swatchHex, setSwatchHex] = useState(UNSET_SWATCH_HEX);
    const resolveSwatch = useCallback(() => setSwatchHex(trackTintHex(track, headerRef.current)), [track]);

    const bound = blank || trackIsBound(arrangement, track);
    // What stands beside the song is as loud as the song: the master sees to it.
    const mixes = bound && !blank && !track.aside;
    const recordKind = trackRecordKind(arrangement, track);
    /** While the lane of an effect that tracks share is chosen, how much of this one goes there. */
    const sending = useSending(trackId);
    const lid = sending && mixes
        ? { db: sending.db, at: placeOfSend(sending.db), most: 0, rest: TRACK_GAIN_MIN_DB, says: `${name} to ${sending.to.name}`, hint: HINTS.laneSend, set: (db: number) => { if (!sending.driven) setSend(trackId, idOf(sending.to), db); } }
        : { db: gainDb, at: mixes ? placeOfDb(gainDb) : 0, most: TRACK_GAIN_MAX_DB, rest: 0, says: `${name} level`, hint: HINTS.laneLevel, set: (db: number) => setLevel(trackId, db) };

    const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
        if (blank) {
            // It has no track yet: its card is all there is to choose, and shows here.
            useEditingContextStore.getState().setSelection('arrangement', { trackIds: [] });
            if (useGraphStore.getState().nodes.has(track.ref)) useGraphStore.getState().selectNode(track.ref);
            return;
        }
        // One of several that are chosen: they stay so while the hand is on them, to go along.
        const among = !event.ctrlKey && !event.metaKey && !event.shiftKey && useEditingContextStore.getState().viewports.arrangement.selection.trackIds.includes(trackId);
        // A pull that says how much goes to the chosen effect leaves that one chosen: a press is known by its end.
        const waits = sending !== null && event.button === 0 && !(event.target as HTMLElement).closest('button, input, [role="slider"]');
        if (!among && !waits) choose(event, arrangement, trackId);
        if (event.button !== 0 || (event.target as HTMLElement).closest('button, input, [role="slider"]')) return;
        const { currentTarget: header, pointerId, clientX: startX, clientY: startY } = event;
        let pull: Pull | null = null;
        const end = (kept: boolean) => {
            cleanup();
            if (pull) pull.end(kept);
            else if (kept && waits) choose(event, arrangement, trackId);
            else if (kept && among) useEditingContextStore.getState().setSelection('arrangement', { trackIds: [trackId] });
            setTurned(null);
        };
        const cleanup = ownPointerGesture(pointerId, {
            move(native) {
                const [dx, dy] = [Math.abs(native.clientX - startX), Math.abs(native.clientY - startY)];
                if (!pull) {
                    if (Math.max(dx, dy) < POINTER_DRAG_THRESHOLD_PX) return;
                    if (dy >= dx) pull = carryLane(header, pointerId, trackId, startY);
                    else if (mixes) {
                        try { header.setPointerCapture(pointerId); } catch { /* Window listeners own completion. */ }
                        const width = faderRef.current!.getBoundingClientRect().width || 1;
                        if (sending?.driven) return;
                        pull = sending ? holdSend(trackId, idOf(sending.to), width, native.clientX) : holdLevel(trackId, width, native.clientX);
                        setTurned('level');
                    }
                }
                pull?.move(native);
            },
            commit: () => end(true),
            abort: () => end(false),
        });
    };

    const turning = useRef(false);
    const turnPan = (to: number) => {
        const store = useArrangementStore.getState();
        if (!turning.current) store.beginGesture('Adjust track pan');
        turning.current = true;
        setTurned('pan');
        store.previewGesture({ kind: 'setTrackPan', trackId, pan: Math.abs(to) < MIDDLE ? 0 : Math.round(to * 100) / 100 });
    };
    const leavePan = () => {
        if (turning.current) useArrangementStore.getState().commitGesture();
        turning.current = false;
        setTurned(null);
    };

    return (
        <div
            ref={headerRef}
            className={`arrangement-track__header${laneHeight < 56 ? ' is-short' : ''}${blank ? ' is-blank' : ''}${silent ? ' is-silent' : ''}${folded === undefined ? '' : ' is-group'}${track.aside ? ' is-aside' : ''}${turned ? ` is-turned is-turned-${turned}` : ''}${sending && mixes ? ' is-sending' : ''}`}
            onPointerDown={onPointerDown}
        >
            <div ref={faderRef} className="arrangement-track__fader" style={{ '--level': lid.at, ...(sending && mixes ? { '--track-tint': trackTint(sending.to) } : {}) } as CSSProperties}>
                {mixes && <input
                    type="range" className="arrangement-track__volume" aria-label={lid.says} aria-valuetext={sayDb(lid.db)}
                    min={TRACK_GAIN_MIN_DB} max={lid.most} step={0.5} value={lid.db}
                    onKeyDown={(event) => {
                        const way = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[event.key];
                        if (!way) return;
                        event.preventDefault();
                        lid.set(Math.max(TRACK_GAIN_MIN_DB, Math.min(lid.most, lid.db + way * (event.shiftKey ? 3 : 0.5))));
                    }}
                    onChange={(event) => lid.set(Number(event.target.value))}
                />}
                <span ref={soundRef} className="arrangement-track__sound" aria-hidden="true" />
                {mixes && <Hint {...lid.hint}><span className="arrangement-track__lid" onDoubleClick={() => lid.set(lid.rest)} /></Hint>}
            </div>
            <span className="arrangement-track__stripe">
                {!blank && <input type="color" aria-label={`Colour for ${name}`} value={swatchHex} onPointerDown={resolveSwatch} onFocus={resolveSwatch} onChange={(event) => useArrangementStore.getState().apply({ kind: 'setTrackColor', trackId, color: event.target.value })} />}
            </span>
            {folded !== undefined && <Hint {...(folded > 0.5 ? HINTS.groupOpen : HINTS.groupFold)}><button type="button" className="arrangement-track__fold" aria-expanded={folded <= 0.5} aria-label={`${folded > 0.5 ? 'Open' : 'Fold'} ${name}`} onClick={() => fold(trackId)}><IconChevronRight size={16} style={{ transform: `rotate(${90 * (1 - folded)}deg)` }} /></button></Hint>}
            <span className="arrangement-track__title">
                <span className="arrangement-track__name" onDoubleClick={() => { if (!blank) nameTrack(trackId); }}>
                    {naming ? <NameField name={name} onName={(next) => { nameTrack(null); void renameTrack(trackId, next); }} onLeave={() => nameTrack(null)} /> : name}
                </span>
                {mixes && <output className="arrangement-track__value" aria-hidden="true">{turned === 'pan' ? sayPan(pan) : sayDb(lid.db)}</output>}
            </span>
            {!blank && <div className="arrangement-track__controls">
                {track.aside ? <CompareButton /> : bound ? (
                    <>
                        <LaneButton tone="mute" data-press={`mute.${songId(trackId)}`} aria-label={`Mute ${name}`} aria-pressed={track.mute === true} onClick={() => useArrangementStore.getState().apply({ kind: 'setTrackMute', trackId, mute: !track.mute })}>M</LaneButton>
                        {/* Alone, there would be nothing to hear of what tracks share. */}
                        {!track.shared && <LaneButton tone="solo" data-press={`solo.${songId(trackId)}`} aria-label={`Solo ${name}`} aria-pressed={track.solo === true} onClick={() => useArrangementStore.getState().apply({ kind: 'setTrackSolo', trackId, solo: !track.solo })}>S</LaneButton>}
                        <Knob className={`arrangement-track__pan${pan ? ' is-on' : ''}`} label={`${name} pan`} title="Left and right" size={22} min={-1} max={1} step={0.05} defaultValue={0} value={pan} format={sayPan} onChange={turnPan} onCommit={leavePan} />
                    </>
                ) : (
                    // It plays nothing until the canvas wires its card to an instrument.
                    <Hint hint="No instrument yet" explain="Press to go to its card on the canvas and wire it to one."><button className="arrangement-track__unbound" type="button" aria-pressed="true" aria-label={`Choose an instrument for ${name}`} onClick={() => { useGraphStore.getState().selectNode(songId(trackId)); useUiViewStore.getState().setSurface('canvas'); }}>Choose instrument</button></Hint>
                )}
                {armed && <Hint hint={`${recordKind === 'audio' ? 'Audio input' : 'MIDI input'}: ${trackRecordInput(arrangement, track)}`}><LaneButton className={`arrangement-arm${isRecording ? ' is-recording' : ''}`} aria-label={`Disarm ${name} for ${recordKind === 'audio' ? 'audio' : 'MIDI'} recording`} aria-pressed onClick={() => useArrangementStore.getState().armTrack(trackId, false)}><span aria-hidden="true">●</span></LaneButton></Hint>}
            </div>}
            {children}
        </div>
    );
}
