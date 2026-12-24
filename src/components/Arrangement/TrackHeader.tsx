import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Hint, Knob, LaneButton } from '@openjammer/oj-ui';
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
import { useSongValue } from '../Nodes/useSongValue';
import { holdLevel, placeOfDb, placeOfGain, sayDb, sayPan, setLevel } from './laneLevel';
import { ownPointerGesture, POINTER_DRAG_THRESHOLD_PX } from './pointerGestureLifetime';
import { registerTimelineLevelWriter } from './timelineSignalLevels';
import { trackTintHex, UNSET_SWATCH_HEX } from './trackTint';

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

/** Where a hand on the header takes it, once it has gone far enough to tell. */
interface Pull {
    move: (event: PointerEvent) => void;
    end: (kept: boolean) => void;
}

/** Carry a track up or down: it goes with the hand, and the others make room where it would land. */
function carry(header: HTMLElement, pointerId: number, trackId: string, startY: number): Pull | null {
    const row = header.closest<HTMLElement>('[data-track-id]');
    const rows = row?.parentElement ? [...row.parentElement.querySelectorAll<HTMLElement>(':scope > [data-track-id]')] : [];
    const from = row ? rows.indexOf(row) : -1;
    if (!row || from < 0) return null;
    const places = rows.map((item) => item.getBoundingClientRect());
    const own = places[from]!;
    let to = from;
    // Only now: a pointer taken on the press would take the double click from the name.
    try { header.setPointerCapture(pointerId); } catch { /* Window listeners own completion. */ }
    row.classList.add('is-carried');
    row.parentElement?.classList.add('is-sorting');
    return {
        move(event) {
            const by = event.clientY - startY;
            const middle = own.top + own.height / 2 + by;
            to = places.filter((place, index) => index !== from && place.top + place.height / 2 < middle).length;
            rows.forEach((item, index) => {
                const makesRoom = index > from && index <= to ? -own.height : index < from && index >= to ? own.height : 0;
                item.style.transform = item === row ? `translateY(${by}px)` : makesRoom ? `translateY(${makesRoom}px)` : '';
            });
        },
        end(kept) {
            for (const item of rows) item.style.transform = '';
            row.classList.remove('is-carried');
            row.parentElement?.classList.remove('is-sorting');
            const target = rows[to]?.dataset.trackId;
            const index = useArrangementStore.getState().arrangement?.tracks.findIndex((item) => idOf(item) === target) ?? -1;
            if (kept && to !== from && index >= 0) useArrangementStore.getState().apply({ kind: 'moveTrack', trackId, index });
        },
    };
}

/**
 * What stands left of a lane: the name of its instrument, on the track's
 * colour. The colour reaches as far as the track is loud, and what it plays
 * runs along inside it. Pull the header sideways for its level, up or down for
 * its place. Mute, solo and where it stands between left and right come when
 * the hand does, and stay while they are on; the rest is in the ring of tools
 * (`laneTools.tsx`). The strip on its edge is pressed for another colour.
 */
export function TrackHeader({ track, arrangement, laneHeight, blank = false, children }: {
    track: ArrangementTrack;
    arrangement: Arrangement;
    laneHeight: number;
    /** Before there is a song: only a name. */
    blank?: boolean;
    children?: ReactNode;
}) {
    const trackId = idOf(track);
    const name = track.name ?? track.ref;
    // Where the song has it, when a line below the track moves it.
    const gainDb = useSongValue(outputStageRefs(track).gain) ?? track.gainDb ?? 0;
    const pan = track.pan ?? 0;
    const armed = useArrangementStore((state) => state.armedTrackIds.includes(trackId));
    const isRecording = useArrangementStore((state) => state.isRecording);
    const [naming, setNaming] = useState(false);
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
    const mixes = bound && !blank;
    const recordKind = trackRecordKind(arrangement, track);

    const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
        if (blank) return;
        // One of several that are chosen: they stay so while the hand is on them, to go along.
        const among = !event.ctrlKey && !event.metaKey && !event.shiftKey && useEditingContextStore.getState().viewports.arrangement.selection.trackIds.includes(trackId);
        if (!among) choose(event, arrangement, trackId);
        if (event.button !== 0 || (event.target as HTMLElement).closest('button, input, [role="slider"]')) return;
        const { currentTarget: header, pointerId, clientX: startX, clientY: startY } = event;
        let pull: Pull | null = null;
        const end = (kept: boolean) => {
            cleanup();
            if (pull) pull.end(kept);
            else if (kept && among) useEditingContextStore.getState().setSelection('arrangement', { trackIds: [trackId] });
            setTurned(null);
        };
        const cleanup = ownPointerGesture(pointerId, {
            move(native) {
                const [dx, dy] = [Math.abs(native.clientX - startX), Math.abs(native.clientY - startY)];
                if (!pull) {
                    if (Math.max(dx, dy) < POINTER_DRAG_THRESHOLD_PX) return;
                    if (dy >= dx) pull = carry(header, pointerId, trackId, startY);
                    else if (mixes) {
                        try { header.setPointerCapture(pointerId); } catch { /* Window listeners own completion. */ }
                        pull = holdLevel(trackId, faderRef.current!.getBoundingClientRect().width || 1, native.clientX);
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
            className={`arrangement-track__header${laneHeight < 56 ? ' is-short' : ''}${blank ? ' is-blank' : ''}${track.mute ? ' is-silent' : ''}${turned ? ` is-turned is-turned-${turned}` : ''}`}
            onPointerDown={onPointerDown}
        >
            <div ref={faderRef} className="arrangement-track__fader" style={{ '--level': mixes ? placeOfDb(gainDb) : 0 } as CSSProperties}>
                {mixes && <input
                    type="range" className="arrangement-track__volume" aria-label={`${name} level`} aria-valuetext={sayDb(gainDb)}
                    min={TRACK_GAIN_MIN_DB} max={TRACK_GAIN_MAX_DB} step={0.5} value={gainDb}
                    onKeyDown={(event) => {
                        const way = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[event.key];
                        if (!way) return;
                        event.preventDefault();
                        setLevel(trackId, Math.max(TRACK_GAIN_MIN_DB, Math.min(TRACK_GAIN_MAX_DB, gainDb + way * (event.shiftKey ? 3 : 0.5))));
                    }}
                    onChange={(event) => setLevel(trackId, Number(event.target.value))}
                />}
                <span ref={soundRef} className="arrangement-track__sound" aria-hidden="true" />
                {mixes && <Hint {...HINTS.laneLevel}><span className="arrangement-track__lid" onDoubleClick={() => setLevel(trackId, 0)} /></Hint>}
            </div>
            <span className="arrangement-track__stripe">
                {!blank && <input type="color" aria-label={`Colour for ${name}`} value={swatchHex} onPointerDown={resolveSwatch} onFocus={resolveSwatch} onChange={(event) => useArrangementStore.getState().apply({ kind: 'setTrackColor', trackId, color: event.target.value })} />}
            </span>
            <span className="arrangement-track__title">
                <span className="arrangement-track__name" onDoubleClick={() => { if (!blank) setNaming(true); }}>
                    {naming ? <NameField name={name} onName={(next) => { setNaming(false); void renameTrack(trackId, next); }} onLeave={() => setNaming(false)} /> : name}
                </span>
                {mixes && <output className="arrangement-track__value" aria-hidden="true">{turned === 'pan' ? sayPan(pan) : sayDb(gainDb)}</output>}
            </span>
            {!blank && <div className="arrangement-track__controls">
                {bound ? (
                    <>
                        <LaneButton tone="mute" aria-label={`Mute ${name}`} aria-pressed={track.mute === true} onClick={() => useArrangementStore.getState().apply({ kind: 'setTrackMute', trackId, mute: !track.mute })}>M</LaneButton>
                        <LaneButton tone="solo" aria-label={`Solo ${name}`} aria-pressed={track.solo === true} onClick={() => useArrangementStore.getState().apply({ kind: 'setTrackSolo', trackId, solo: !track.solo })}>S</LaneButton>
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
