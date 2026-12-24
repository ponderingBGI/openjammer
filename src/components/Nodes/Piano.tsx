/** The piano on a card: what a keyboard and a device with keys are played by, and where their notes light. */

import { memo, useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { KeyTile } from '@openjammer/oj-ui';
import { labelForKey, pressKey, releaseKey, useCoreKeys } from '../../core/coreKeys';
import { useKeyCaps } from '../../core/keyCaps';
import { useHeld } from '../../core/useHeldKeys';
import { noteName } from '../controls/noteNames';
import { pointerVelocity } from './pointerVelocity';

const BLACK = new Set([1, 3, 6, 8, 10]);

/**
 * Two octaves of piano from the octave the computer keys play, or the keys a
 * device has (`range`). Pressing a key
 * plays it until the pointer lets go or leaves. While the keys of the computer
 * play this node, the letter on a key is the one that plays it; and for a
 * moment where one was pressed and no keyboard was on (`asked`).
 */
export const Piano = memo(function Piano({ node, live, asked = false, range, pads }: { node: string; live: boolean; asked?: boolean; range?: readonly [low: number, high: number]; pads?: ReadonlySet<number> }) {
    const octave = useCoreKeys((state) => state.octave);
    useKeyCaps();
    const held = useHeld(node);
    const pointerKeys = useRef(new Map<number, number>());
    const [low, high] = range ?? [48 + 12 * octave, 72 + 12 * octave];
    const keys = Array.from({ length: high - low + 1 }, (_, i) => low + i);
    // A device moved up or down by octaves lights the key a hand is on; its pads (`pads`) light themselves.
    const lit = range ? new Set([...held].filter((key) => !pads?.has(key) || (key >= low && key <= high)).map((key) => (key < low ? key + 12 * Math.ceil((low - key) / 12) : key > high ? key - 12 * Math.ceil((key - high) / 12) : key))) : held;
    const down = (key: number) => (event: ReactPointerEvent) => {
        event.stopPropagation();
        event.preventDefault();
        (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
        pointerKeys.current.set(event.pointerId, key);
        pressKey(node, key, pointerVelocity(event));
    };
    // Keys still held when the face goes (the canvas hid, or the node went)
    // are let go: no pointer will lift them here.
    useEffect(() => {
        const held = pointerKeys.current;
        return () => {
            for (const key of held.values()) releaseKey(node, key);
            held.clear();
        };
    }, [node]);
    const up = (event: ReactPointerEvent) => {
        const key = pointerKeys.current.get(event.pointerId);
        if (key === undefined) return;
        pointerKeys.current.delete(event.pointerId);
        releaseKey(node, key);
    };
    const whites = keys.filter((key) => !BLACK.has(key % 12));
    return <div className={asked ? 'core-piano is-asked' : 'core-piano'} role="group" aria-label={`${node} piano`} style={{ '--core-piano-whites': whites.length } as React.CSSProperties} onMouseDown={(event) => event.stopPropagation()}>
        {keys.map((key) => {
            const black = BLACK.has(key % 12);
            const index = whites.filter((white) => white < key).length;
            return <KeyTile
                key={key}
                variant={black ? 'black' : 'white'}
                className="core-piano__key"
                style={{ '--core-piano-at': black ? index - 0.3 : index } as React.CSSProperties}
                active={lit.has(key)}
                aria-pressed={lit.has(key)}
                aria-label={noteName(key)}
                hint={live || asked ? labelForKey(key, octave) : undefined}
                tabIndex={-1}
                onPointerDown={down(key)}
                onPointerUp={up}
                onPointerCancel={up}
                onLostPointerCapture={up}
                data-core-key={key}
            />;
        })}
    </div>;
});
