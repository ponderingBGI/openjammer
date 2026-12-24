import { useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { ArrangementClip, ClipFade } from '../../song/types';
import type { Verb } from '../../song/verbs';
import { useArrangementStore } from '../../store/arrangementStore';
import { ownPointerGesture } from './pointerGestureLifetime';
import { Hint } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { dbToGain, fadeLabel, fadeLine, fadePath, gainHeight, gainLabel, gainToDb, nextShape } from './clipShape';
import { pointGone, pointMoved, pullPoint } from './levelPoint';

/** Points nearer to each other than this could not be told apart: closer in, more of them can be taken. */
const GRIP_PX = 9;

/**
 * A clip's level and fades, over the clip. The fades of a clip of sound are
 * drawn as the part of the sound they take away, a handle at the inner end of
 * each: drag it along the clip, double-click it for the next curve. Each drag
 * is one step of undo, through the same verbs the agent uses (`setClipFade`,
 * `setClipGain`). The handles show on a chosen or hovered clip; the fades
 * always show, since they are what is heard. The line of its level is the
 * clip's own, for the hand (`useClipGesture.ts`); here it is for the keys.
 *
 * It lies beside the clip's button rather than inside it, so the handles are
 * controls of their own (sliders, with arrow keys) and not inside another.
 */
export function ClipShapeView({ clip, fades, levelled, left, y, width, height, top, pxPerTick, ppq, bpm, selected, name, heldPoint = null, onHoldPoint = () => undefined }: {
    clip: ArrangementClip;
    /** It has fades: it is a sound. */
    fades: boolean;
    /** There is room for the line of its level. */
    levelled: boolean;
    left: number;
    /** Where the clip stands in its lane. */
    y: number;
    width: number;
    height: number;
    /** Where the sound starts below the clip's top: under the name bar. */
    top: number;
    pxPerTick: number;
    ppq: number;
    bpm: number;
    selected: boolean;
    name: string;
    /** The point of its line that a hand has. */
    heldPoint?: number | null;
    onHoldPoint?: (at: number | null) => void;
}) {
    const [readout, setReadout] = useState<string | null>(null);
    const clipId = clip.id;
    if (!clipId) return null;
    const sound = Math.max(1, height - top);
    const fadeInPx = Math.min(width, (clip.fadeIn?.lengthTick ?? 0) * pxPerTick);
    const fadeOutPx = Math.min(width, (clip.fadeOut?.lengthTick ?? 0) * pxPerTick);
    const lineY = top + sound * (1 - gainHeight(clip.gain));
    const locked = clip.locked === true;

    const fadeVerb = (edge: 'in' | 'out', fade: ClipFade | undefined): Verb => ({ kind: 'setClipFade', clipId, edge, fade });
    /**
     * How long a fade may grow: up to where the other one starts, so the two grips never cross;
     * a fade that is longer already (the song may hold overlapping fades) keeps its length.
     */
    const room = (edge: 'in' | 'out') => Math.max(0, clip.lengthTick - ((edge === 'in' ? clip.fadeOut : clip.fadeIn)?.lengthTick ?? 0), (edge === 'in' ? clip.fadeIn : clip.fadeOut)?.lengthTick ?? 0);
    const withLength = (edge: 'in' | 'out', ticks: number): ClipFade | undefined => {
        const was = edge === 'in' ? clip.fadeIn : clip.fadeOut;
        const length = Math.max(0, Math.min(room(edge), Math.round(ticks)));
        if (!length) return undefined;
        return was?.shape ? { lengthTick: length, shape: was.shape } : { lengthTick: length };
    };

    /** One drag, one step of undo: previews while it moves, commits on release, and Escape puts it back. */
    const drag = (event: ReactPointerEvent<HTMLElement>, label: string, verbsAt: (move: PointerEvent) => { verbs: Verb[]; said: string }) => {
        if (event.button !== 0 || locked) return;
        event.stopPropagation();
        event.preventDefault();
        // A second pointer while one drags: the first one's gesture is left as it is.
        if (useArrangementStore.getState().isGestureOpen()) return;
        const store = useArrangementStore.getState();
        store.beginGesture(label);
        let moved = false;
        const finish = (commit: boolean) => {
            cleanup();
            setReadout(null);
            if (commit && moved) useArrangementStore.getState().commitGesture();
            else useArrangementStore.getState().abortGesture();
        };
        const cleanup = ownPointerGesture(event.pointerId, {
            move: (move) => {
                const { verbs, said } = verbsAt(move);
                moved = true;
                useArrangementStore.getState().previewGesture(verbs);
                setReadout(said);
            },
            commit: () => finish(true),
            abort: () => finish(false),
        });
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Window listeners own completion. */ }
    };

    const fadeDown = (edge: 'in' | 'out') => (event: ReactPointerEvent<HTMLElement>) => {
        const box = event.currentTarget.parentElement!.getBoundingClientRect();
        drag(event, edge === 'in' ? 'Fade clip in' : 'Fade clip out', (move) => {
            const px = edge === 'in' ? move.clientX - box.left : box.right - move.clientX;
            const fade = withLength(edge, px / pxPerTick);
            return { verbs: [fadeVerb(edge, fade)], said: fadeLabel(edge, fade, ppq, bpm) };
        });
    };

    const apply = (verb: Verb) => {
        if (!locked) useArrangementStore.getState().apply(verb);
    };

    const fadeKey = (edge: 'in' | 'out') => (event: KeyboardEvent<HTMLElement>) => {
        const was = (edge === 'in' ? clip.fadeIn : clip.fadeOut)?.lengthTick ?? 0;
        const step = Math.max(1, Math.round(ppq / (event.shiftKey ? 64 : 16)));
        // Right makes a fade in longer and a fade out shorter: the handle moves the way the arrow points.
        const sign = edge === 'in' ? 1 : -1;
        let next: number | null = null;
        if (event.key === 'ArrowRight') next = was + sign * step;
        else if (event.key === 'ArrowLeft') next = was - sign * step;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'Enter') {
            // Taken here: Enter does not also open the clip that is selected.
            event.preventDefault();
            event.stopPropagation();
            const fade = edge === 'in' ? clip.fadeIn : clip.fadeOut;
            if (fade) apply(fadeVerb(edge, { ...fade, shape: nextShape(fade.shape) }));
        }
        if (next === null) return;
        event.preventDefault();
        event.stopPropagation();
        apply(fadeVerb(edge, withLength(edge, next)));
    };

    const gainKey = (event: KeyboardEvent<HTMLElement>) => {
        const db = Math.max(-60, gainToDb(clip.gain));
        const step = event.shiftKey ? 0.1 : 1;
        let next: number | null = null;
        if (event.key === 'ArrowUp') next = db + step;
        else if (event.key === 'ArrowDown') next = db - step;
        else if (event.key === 'Home') next = 0;
        if (next === null) return;
        event.preventDefault();
        event.stopPropagation();
        const gain = dbToGain(next);
        apply({ kind: 'setClipGain', clipId, gain: gain === 1 ? undefined : gain });
    };

    const { gain = 1, envelope = [] } = clip;
    let last = -Infinity;
    const points = envelope.flatMap(({ tick, gain: by }, at) => {
        const x = tick * pxPerTick;
        if (at !== heldPoint && x - last < GRIP_PX) return [];
        last = x;
        return [{ at, x, loud: gain * by }];
    });
    const pointKey = (at: number, loud: number) => (event: KeyboardEvent<HTMLElement>) => {
        const along = Math.max(1, Math.round(ppq / (event.shiftKey ? 64 : 16)));
        const db = Math.max(-60, gainToDb(loud));
        const step = event.shiftKey ? 0.1 : 1;
        const keys: Record<string, () => Verb[]> = {
            ArrowUp: () => pointMoved(clip, at, 0, dbToGain(db + step)),
            ArrowDown: () => pointMoved(clip, at, 0, dbToGain(db - step)),
            ArrowLeft: () => pointMoved(clip, at, -along, loud),
            ArrowRight: () => pointMoved(clip, at, along, loud),
            Home: () => pointMoved(clip, at, 0, 1),
            Delete: () => pointGone(clip, at),
            Backspace: () => pointGone(clip, at),
        };
        const verbs = keys[event.key];
        if (!verbs || locked) return;
        // Taken here: the clip that is chosen stays where it is, and stays.
        event.preventDefault();
        event.stopPropagation();
        useArrangementStore.getState().apply(verbs());
    };

    const cycle = (edge: 'in' | 'out') => (event: React.MouseEvent) => {
        event.stopPropagation();
        const fade = edge === 'in' ? clip.fadeIn : clip.fadeOut;
        if (fade) apply(fadeVerb(edge, { ...fade, shape: nextShape(fade.shape) }));
    };

    const inPath = fadePath('in', clip.fadeIn?.shape, fadeInPx, width, sound, top);
    const outPath = fadePath('out', clip.fadeOut?.shape, fadeOutPx, width, sound, top);
    return (
        <div className={`arrangement-clip-shape${selected ? ' is-selected' : ''}${locked ? ' is-locked' : ''}`} style={{ left, top: y, width, height }} data-clip-shape={clipId}>
            {fades && (inPath || outPath) && <svg className="arrangement-clip-shape__fades" width={width} height={height} aria-hidden="true">
                {inPath && <path className="arrangement-clip-shape__cut" d={inPath} />}
                {outPath && <path className="arrangement-clip-shape__cut" d={outPath} />}
                {inPath && <path className="arrangement-clip-shape__curve" d={fadeLine('in', clip.fadeIn?.shape, fadeInPx, width, sound, top)} />}
                {outPath && <path className="arrangement-clip-shape__curve" d={fadeLine('out', clip.fadeOut?.shape, fadeOutPx, width, sound, top)} />}
            </svg>}
            {levelled && <span
                    className="arrangement-clip-shape__gain"
                    style={{ top: lineY }}
                    role="slider"
                    tabIndex={0}
                    aria-label={`Gain of ${name}`}
                    aria-orientation="vertical"
                    aria-valuemin={-60}
                    aria-valuemax={12}
                    aria-valuenow={Math.max(-60, Math.round(gainToDb(clip.gain) * 10) / 10)}
                    aria-valuetext={gainLabel(clip.gain)}
                    onKeyDown={gainKey}
                />}
            {levelled && points.map(({ at, x, loud }) => <Hint key={at} {...HINTS.clipPoint} describe={false}><span
                className={`arrangement-clip-shape__point${at === heldPoint ? ' is-held' : ''}`}
                style={{ left: x, top: top + sound * (1 - gainHeight(loud)) }}
                role="slider"
                tabIndex={0}
                aria-label={`Point ${at + 1} of the gain of ${name}`}
                aria-orientation="vertical"
                aria-valuemin={-60}
                aria-valuemax={12}
                aria-valuenow={Math.max(-60, Math.round(gainToDb(loud) * 10) / 10)}
                aria-valuetext={gainLabel(loud)}
                onPointerDown={(event) => pullPoint(event, clip, { at }, sound, pxPerTick, onHoldPoint)}
                onDoubleClick={(event) => { event.stopPropagation(); if (!locked) useArrangementStore.getState().apply(pointGone(clip, at)); }}
                onKeyDown={pointKey(at, loud)}
            ><b>{gainLabel(loud)}</b></span></Hint>)}
            {fades && width >= 24 && <>
                <Hint hint={fadeLabel('in', clip.fadeIn, ppq, bpm)} explain={HINTS.clipFade.explain}><span
                    className="arrangement-clip-shape__fade is-in"
                    style={{ left: fadeInPx, top }}
                    role="slider"
                    tabIndex={0}
                    aria-label={`Fade in of ${name}`}
                    aria-valuemin={0}
                    aria-valuemax={room('in')}
                    aria-valuenow={clip.fadeIn?.lengthTick ?? 0}
                    aria-valuetext={fadeLabel('in', clip.fadeIn, ppq, bpm)}
                    onPointerDown={fadeDown('in')}
                    onDoubleClick={cycle('in')}
                    onKeyDown={fadeKey('in')}
                /></Hint>
                <Hint hint={fadeLabel('out', clip.fadeOut, ppq, bpm)} explain={HINTS.clipFade.explain}><span
                    className="arrangement-clip-shape__fade is-out"
                    style={{ right: fadeOutPx, top }}
                    role="slider"
                    tabIndex={0}
                    aria-label={`Fade out of ${name}`}
                    aria-valuemin={0}
                    aria-valuemax={room('out')}
                    aria-valuenow={clip.fadeOut?.lengthTick ?? 0}
                    aria-valuetext={fadeLabel('out', clip.fadeOut, ppq, bpm)}
                    onPointerDown={fadeDown('out')}
                    onDoubleClick={cycle('out')}
                    onKeyDown={fadeKey('out')}
                /></Hint>
            </>}
            {readout && <span className="arrangement-clip-shape__readout" role="status">{readout}</span>}
        </div>
    );
}
