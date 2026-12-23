/**
 * The keys beside the notes one is inside of, in the track's header, so the
 * notes start where the timeline does. Press one to hear it, drag them to go up
 * and down, or sideways to make them wider or narrower. They go down by
 * themselves under what is played.
 */

import { useRef, type CSSProperties } from 'react';
import { useTrackLaneViewStore, type PitchRange } from '../../store/trackLaneViewStore';
import { ownPointerGesture, POINTER_DRAG_THRESHOLD_PX } from '../Arrangement/pointerGestureLifetime';
import { auditionPianoRollNote } from './actions';
import { capture } from './dragEdit';
import { GM_DRUM_NAMES, isBlackPitch, movePitches, pitchesShown, pitchName, scalePitches } from './geometry';
import { useWheel, wheelPitches } from './useWheel';

export function KeyBed({ trackRef, pitches, top, row, height, drums, at, held }: {
    trackRef: string;
    pitches: PitchRange;
    top: number;
    row: number;
    height: number;
    drums: boolean;
    at: number;
    /** What a hand holds down right now. */
    held: readonly number[];
}) {
    const ref = useRef<HTMLDivElement>(null);
    useWheel(ref, (event) => wheelPitches(event, { pitches, row, top: ref.current!.getBoundingClientRect().top, height, drums }));
    return (
        <div ref={ref} className={`piano-keys${drums ? ' is-drums' : ' oj-piano'}`} role="list" aria-label="Keys" style={{ top, height, opacity: at } as CSSProperties}>
            {pitchesShown(pitches).map((pitch) => (
                <div
                    key={pitch}
                    role="listitem"
                    aria-label={(drums && GM_DRUM_NAMES[pitch]) || pitchName(pitch)}
                    data-key={pitch}
                    className={`piano-key${isBlackPitch(pitch) ? ' is-black' : pitch % 12 === 0 ? ' is-c' : pitch % 12 === 5 ? ' is-f' : ''}${held.includes(pitch) ? ' is-down' : ''}`}
                    style={{ top: (pitches.hi - pitch) * row, height: row }}
                    onPointerDown={(event) => {
                        if (event.button !== 0) return;
                        event.stopPropagation();
                        const voice = auditionPianoRollNote(trackRef, pitch, 96, 'on') ?? undefined;
                        const quiet = () => { if (voice !== undefined) auditionPianoRollNote(trackRef, pitch, 0, 'off', voice); };
                        const from = { x: event.clientX, y: event.clientY };
                        /** Up and down or sideways: whichever the hand did first. */
                        let sideways: boolean | null = null;
                        const look = useTrackLaneViewStore.getState().lookInside;
                        const release = ownPointerGesture(event.pointerId, {
                            move: (native) => {
                                const [x, y] = [native.clientX - from.x, native.clientY - from.y];
                                if (sideways === null && Math.hypot(x, y) < POINTER_DRAG_THRESHOLD_PX) return;
                                sideways ??= Math.abs(x) > Math.abs(y);
                                look({ pitches: sideways ? scalePitches(pitches, Math.exp(x / 120), pitch + 0.5, height, drums) : movePitches(pitches, y / row) });
                            },
                            commit: () => { release(); quiet(); },
                            abort: () => { release(); quiet(); look({ pitches }); },
                        }, 'pianoroll');
                        capture(event);
                    }}
                >
                    {drums ? GM_DRUM_NAMES[pitch] ?? pitchName(pitch) : pitch % 12 === 0 ? pitchName(pitch) : ''}
                </div>
            ))}
        </div>
    );
}
