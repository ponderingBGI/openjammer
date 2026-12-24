/**
 * What a hand just did to a dial while the song played, hanging on its card
 * (`song/turns.ts`): the curve is drawn as the dial turns. A press puts it in the
 * song, and it flies to its place in the timeline; left alone it goes away.
 */

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Hint } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { prefersReducedMotion } from '../../motion/spring';
import { goesInSteps, placeOnDial } from '../../song/automation';
import { keepMove, lookAtMove, useMove, type Move } from '../../song/turns';
import { canvasCovered, useCanvasStore } from '../../store/canvasStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { yOnLine } from '../Arrangement/automationLine';
import './MoveTag.css';

const WIDTH = 100;
const HEIGHT = 30;
/** A small movement is drawn as if it were this much of its dial, so that it neither looks like nothing nor like all of it. */
const LEAST = 0.2;
/** The room the tag takes below a card, on the screen. */
const ROOM = 60;
const LEAVES_MS = 180;
const FLIGHT_MS = 520;

type Dial = Move['dials'][number];

/** The part of its dial a movement is drawn in. */
function part({ points, param }: Dial): { floor: number; spread: number } {
    const places = points.map(({ value }) => placeOnDial(param, value));
    const [low, high] = [Math.min(...places), Math.max(...places)];
    const spread = Math.max(LEAST, high - low);
    return { floor: Math.max(0, Math.min(1 - spread, (low + high - spread) / 2)), spread };
}

/** Its way, from edge to edge of the tag. */
function way(dial: Dial, [from, to]: Move['span']): string {
    const { floor, spread } = part(dial);
    const at = dial.points.map(({ tick, value }) => `${(((tick - from) / (to - from || 1)) * WIDTH).toFixed(1)} ${((1 - (placeOnDial(dial.param, value) - floor) / spread) * HEIGHT).toFixed(1)}`);
    return `M${goesInSteps(dial.param) ? at.map((point, i) => (i ? `H${point.split(' ')[0]}V${point.split(' ')[1]}` : point)).join('') : at.join('L')}`;
}

/** The curve leaves its tag and becomes the line in the timeline. */
function fly(curve: SVGSVGElement, laneId: string, dial: Dial, [from, to]: Move['span']): void {
    const start = curve.getBoundingClientRect();
    const flying = curve.cloneNode(true) as SVGSVGElement;
    // The others are in the song too, but one line of a track is shown at a time.
    [...flying.children].slice(1).forEach((other) => other.remove());
    // Once the line is drawn there.
    requestAnimationFrame(() => {
        const field = document.querySelector<HTMLElement>(`.arrangement-automation__field[data-lane-id="${CSS.escape(laneId)}"]`);
        field?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        if (!field || prefersReducedMotion() || !flying.animate) return;
        const { left, top } = field.getBoundingClientRect();
        const { pxPerTick } = useEditingContextStore.getState().viewports.arrangement;
        const { floor, spread } = part(dial);
        const box = (x: number, y: number, width: number, height: number) => ({ left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` });
        flying.classList.add('move-tag__flying');
        document.body.append(flying);
        const options = { duration: FLIGHT_MS, easing: 'cubic-bezier(0.3, 0, 0.15, 1)' };
        void flying.animate([
            box(start.left, start.top, start.width, start.height),
            box(left + from * pxPerTick, top + yOnLine(floor + spread), Math.max(2, (to - from) * pxPerTick), yOnLine(floor) - yOnLine(floor + spread)),
        ], options).finished.finally(() => flying.remove());
        field.querySelector('.arrangement-automation__curve')?.animate([{ opacity: 0 }, { opacity: 0, offset: 0.9 }, { opacity: 1 }], options);
    });
}

function Tag({ move, leaving }: { move: Move; leaving: boolean }) {
    const curve = useRef<SVGSVGElement>(null);
    const [host, setHost] = useState<Element | null>(null);
    const [above, setAbove] = useState(false);
    const zoom = useCanvasStore((state) => state.zoom);
    useLayoutEffect(() => {
        const card = document.querySelector(`[data-canvas-node-root="${CSS.escape(move.node)}"] .oj-node`);
        setHost(card);
        if (card) setAbove(card.getBoundingClientRect().bottom + ROOM > window.innerHeight - canvasCovered().bottom);
    }, [move.node]);
    if (!host) return null;
    const keep = () => {
        const { dials, span } = move;
        const drawn = curve.current;
        const [lane] = keepMove();
        if (drawn && lane) fly(drawn, lane, dials[0]!, span);
    };
    return createPortal(<div
        className={`move-tag${above ? ' is-above' : ''}${move.held ? ' is-held' : ''}${leaving ? ' is-leaving' : ''}`}
        style={{ '--unzoom': Math.min(2, 1 / zoom) } as CSSProperties}
        onMouseDown={(event) => event.stopPropagation()}
        onPointerEnter={() => lookAtMove(true)}
        onPointerLeave={() => lookAtMove(false)}
    >
        <Hint {...HINTS.keepMove}>
            <button type="button" aria-label="Put this movement in the song" onClick={(event) => { event.stopPropagation(); keep(); }} onFocus={() => lookAtMove(true)} onBlur={() => lookAtMove(false)}>
                <svg ref={curve} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" aria-hidden="true">
                    {move.dials.map((dial) => <path key={dial.ref} d={way(dial, move.span)} />)}
                </svg>
            </button>
        </Hint>
    </div>, host);
}

export function MoveTag() {
    const move = useMove((state) => state.move);
    // It is seen going.
    const [shown, setShown] = useState(move);
    if (move && shown !== move) setShown(move);
    useEffect(() => {
        if (move || !shown) return undefined;
        const gone = setTimeout(() => setShown(null), LEAVES_MS);
        return () => clearTimeout(gone);
    }, [move, shown]);
    return shown && <Tag key={shown.id} move={shown} leaving={!move} />;
}
