/**
 * The pieces an `audio.slicer` cuts its sample into, over its wave: press one
 * and it sounds, slide over them and each sounds in turn. The one that is heard
 * fills as it plays, whoever plays it: the hand, the keys, the song or a cable.
 */

import { useCallback, useEffect, useRef, type PointerEvent } from 'react';
import { KEY_VELOCITY, pressKey, releaseKey } from '../../../core/coreKeys';
import { pieceAt, pieceOf } from '../../../core/slices';
import { useStruck } from '../../../core/useStruck';
import './SampleSlices.css';

export function SampleSlices({ node, cuts, first, seconds, from }: {
    node: string;
    /** Where each piece starts and the last one ends, as parts of the sample (`cutsOf`). */
    cuts: readonly number[];
    /** The key of the first piece. */
    first: number;
    /** How long the whole sample is heard. */
    seconds: number;
    /** The output wired into the notes, if one is. */
    from: string | undefined;
}) {
    const count = cuts.length - 1;
    const box = useRef<HTMLDivElement>(null);
    // As they are when a piece is struck, which is between two renders.
    const now = useRef(cuts);
    useEffect(() => { now.current = cuts; });
    const strike = useCallback((piece: number, velocity: number) => {
        const one = box.current?.children[piece]?.firstElementChild;
        one?.getAnimations?.().forEach((before) => before.cancel());
        one?.animate?.(
            [{ transform: 'scaleX(0)', opacity: 0.35 + 0.65 * velocity }, { transform: 'scaleX(1)', opacity: 0.25, offset: 0.98 }, { transform: 'scaleX(1)', opacity: 0 }],
            Math.max(180, (now.current[piece + 1]! - now.current[piece]!) * seconds * 1000),
        );
    }, [seconds]);
    useStruck(node, from, useCallback((key: number, velocity: number) => strike(pieceOf(key, first, count), velocity), [strike, first, count]));

    /** The key each finger holds down. */
    const hands = useRef(new Map<number, number | null>());
    // A piece still held when the card goes is let go: no pointer will lift there.
    useEffect(() => {
        const held = hands.current;
        return () => {
            for (const key of held.values()) if (key !== null) releaseKey(node, key);
            held.clear();
        };
    }, [node]);
    const under = (event: PointerEvent) => {
        const rect = box.current!.getBoundingClientRect();
        return rect.width > 0 ? pieceAt(cuts, (event.clientX - rect.left) / rect.width) : null;
    };
    const lift = (pointer: number) => {
        const key = hands.current.get(pointer);
        if (key !== undefined && key !== null) releaseKey(node, key);
        hands.current.delete(pointer);
    };
    const land = (event: PointerEvent, piece: number) => {
        const key = Math.min(127, Math.round(first) + piece);
        const velocity = event.pointerType === 'pen' && event.pressure > 0 ? 0.3 + 0.7 * event.pressure : KEY_VELOCITY;
        // Another finger may hold it: a piece that is hit again starts again.
        releaseKey(node, key);
        pressKey(node, key, velocity);
        hands.current.set(event.pointerId, key);
        strike(piece, velocity);
    };
    const up = (event: PointerEvent) => lift(event.pointerId);

    return <div
        ref={box}
        className="core-slices"
        role="group"
        aria-label={`${node} pieces`}
        // Neither is a press on the card: it would open, and push the wave away under the finger.
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => {
            const piece = event.button === 0 ? under(event) : null;
            if (piece === null) return;
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.setPointerCapture?.(event.pointerId);
            land(event, piece);
        }}
        onPointerMove={(event) => {
            const was = hands.current.get(event.pointerId);
            if (was === undefined) return;
            const piece = under(event);
            if (piece !== null && was === Math.min(127, Math.round(first) + piece)) return;
            lift(event.pointerId);
            if (piece === null) hands.current.set(event.pointerId, null);
            else land(event, piece);
        }}
        onPointerUp={up}
        onPointerCancel={up}
        onLostPointerCapture={up}
    >
        {cuts.slice(0, -1).map((left, piece) => <div key={piece} className="core-slices__piece" data-piece={piece + 1} style={{ left: `${left * 100}%`, width: `${Math.max(0, cuts[piece + 1]! - left) * 100}%` }}>
            <span className="core-slices__heard" />
        </div>)}
    </div>;
}
