import { useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Hint } from '@openjammer/oj-ui';
import { announce } from '../../a11y/announce';
import { HINTS } from '../../hints';
import { keepShown } from '../../song/playInk';
import { pullOut, rounds, useShow } from '../../song/show';
import { dropMove } from '../../song/turns';
import type { Location } from '../../song/types';
import type { Verb } from '../../song/verbs';
import { useArrangementStore } from '../../store/arrangementStore';
import { dragEdit } from '../PianoRoll/dragEdit';

/**
 * What a loop was played like, rolled up at its end: each round it is thicker
 * and turns on. Pull it, and the last rounds come off into the song; a press
 * lets off all of them. The roll of a clip repeats it, and this one repeats
 * the loop, but as it was heard.
 */
export function LoopRoll({ loop, pxPerTick, onOut }: {
    loop: Location & { endTick: number };
    pxPerTick: number;
    /** They are out: from where to where the rounds lie now. */
    onOut?: (from: number, to: number) => void;
}) {
    const show = useShow((state) => state.show);
    /** While a hand pulls: how many rounds are out. */
    const [out, setOut] = useState<number | null>(null);
    /** The edit for so many rounds: the same clips each time the hand comes by. */
    const edits = useRef(new Map<number, Verb[]>());
    const isHere = show?.startTick === loop.startTick && show.endTick === loop.endTick;
    if (!show || (!isHere && out === null)) return null;

    const all = () => {
        void keepShown();
        const { arrangement, apply } = useArrangementStore.getState();
        const verbs = arrangement ? pullOut(arrangement) : [];
        if (!verbs.length) return;
        apply([{ kind: 'compound', verbs }]);
        // A dial's movement in the loop is in what came out.
        dropMove();
        announce(`${show.rounds} rounds are in the song.`);
        onOut?.(loop.startTick, loop.startTick + show.rounds * (loop.endTick - loop.startTick));
    };
    const pull = (event: ReactPointerEvent<HTMLElement>) => {
        event.stopPropagation();
        if (event.button !== 0 || useArrangementStore.getState().isGestureOpen()) return;
        void keepShown();
        const { arrangement } = useArrangementStore.getState();
        if (!arrangement) return;
        const roll = event.currentTarget;
        const field = roll.closest('.arrangement-ruler-content')!;
        const tickAt = (clientX: number) => (clientX - field.getBoundingClientRect().left) / pxPerTick;
        const long = loop.endTick - loop.startTick;
        const held = loop.endTick - tickAt(event.clientX);
        const played = rounds();
        edits.current.clear();
        let count = 1;
        dragEdit(event, {
            label: 'Unroll the loop',
            on: 'arrangement',
            edit: (hand) => {
                count = Math.max(1, Math.min(played.length, Math.round((tickAt(hand.clientX) + held - loop.startTick) / long)));
                setOut(count);
                const known = edits.current.get(count) ?? pullOut(arrangement, count, played);
                edits.current.set(count, known);
                return known;
            },
            end: ({ dragged, kept }) => {
                setOut(null);
                roll.blur();
                if (!kept) return;
                if (!dragged) return all();
                dropMove();
                if (count < 2) return;
                announce(`${count} rounds are in the song.`);
                onOut?.(loop.startTick, loop.startTick + count * long);
            },
        });
    };
    const key = (event: KeyboardEvent) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        all();
    };
    const left = show.rounds - (out ?? 1);
    // Thicker with each round, and less so the thicker it is.
    const size = 0.62 + 0.38 * (1 - 1 / (1 + left / 5));

    return (
        <Hint {...HINTS.loopRoll}>
            <button
                type="button"
                className={`arrangement-loop-roll${out === null ? '' : ' is-pulling'}`}
                style={{ left: loop.endTick * pxPerTick }}
                aria-label={`Unroll ${show.rounds} rounds into the song`}
                onPointerDown={pull}
                onKeyDown={key}
            >
                <svg width="18" height="18" viewBox="-9 -9 18 18" aria-hidden="true" style={{ scale: size }}>
                    <circle r="8.25" />
                    <path d="M0 0a1.6 1.6 0 0 1 3.2 0a3.4 3.4 0 0 1-6.8 0a4.6 4.6 0 0 1 9.2 0a5.9 5.9 0 0 1-9.6 4.6" style={{ rotate: `${left * 0.4}turn` }} />
                </svg>
                {out !== null && <span key={out}>×{out}</span>}
            </button>
        </Hint>
    );
}
