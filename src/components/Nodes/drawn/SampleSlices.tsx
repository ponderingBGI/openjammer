/**
 * The pieces an `audio.slicer` cuts its sample into, over its wave: press one
 * and it sounds, slide over them and each sounds in turn. The one that is heard
 * fills as it plays, whoever plays it: the hand, the keys, the song or a cable.
 */

import { useCallback, useRef } from 'react';
import { pressKey, releaseKey } from '../../../core/coreKeys';
import type { Crop } from '../../../core/sampleCrop';
import { useStruck } from '../../../core/useStruck';
import { cutAt, pieceAt, pieceOf } from './slices';
import { useHands } from './useHands';
import './SampleSlices.css';

export function SampleSlices({ node, crop, count, first, seconds, from }: {
    node: string;
    crop: Crop;
    count: number;
    /** The key of the first piece. */
    first: number;
    /** How long a piece is heard. */
    seconds: number;
    /** The output wired into the notes, if one is. */
    from: string | undefined;
}) {
    const box = useRef<HTMLDivElement>(null);
    const strike = useCallback((piece: number, velocity: number) => {
        const one = box.current?.children[piece]?.firstElementChild;
        one?.getAnimations?.().forEach((before) => before.cancel());
        one?.animate?.(
            [{ transform: 'scaleX(0)', opacity: 0.35 + 0.65 * velocity }, { transform: 'scaleX(1)', opacity: 0.25, offset: 0.98 }, { transform: 'scaleX(1)', opacity: 0 }],
            Math.max(180, seconds * 1000),
        );
    }, [seconds]);
    useStruck(node, from, useCallback((key: number, velocity: number) => strike(pieceOf(key, first, count), velocity), [strike, first, count]));

    const keyOf = (piece: number) => Math.min(127, Math.round(first) + piece);
    const { on } = useHands<{ piece: number; velocity?: number }>({
        width: 1, height: 1,
        same: (a, b) => a.piece === b.piece,
        under: ([x]) => {
            const piece = pieceAt(crop, count, x);
            return piece === null ? null : { piece };
        },
        land: ({ piece }, _, velocity) => {
            // Another finger may hold it: a piece that is hit again starts again.
            releaseKey(node, keyOf(piece));
            pressKey(node, keyOf(piece), velocity);
            strike(piece, velocity);
        },
        lift: ({ piece }) => releaseKey(node, keyOf(piece)),
    });

    return <div
        ref={box}
        className="core-slices"
        role="group"
        aria-label={`${node} pieces`}
        {...on}
        // Between two pieces neither is a press on the card: it would open, and push the wave away under the finger.
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
    >
        {Array.from({ length: count }, (_, piece) => {
            const left = cutAt(crop, count, piece);
            return <div key={piece} className="core-slices__piece" data-piece={piece + 1} style={{ left: `${left * 100}%`, width: `${Math.max(0, cutAt(crop, count, piece + 1) - left) * 100}%` }}>
                <span className="core-slices__heard" />
            </div>;
        })}
    </div>;
}
