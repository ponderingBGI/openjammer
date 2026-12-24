/**
 * The card of a recorded instrument: the thing itself (`bodies.ts`), played with a hand and
 * seen playing. What a cable brings it, from the keys, the song or a sequencer, moves the
 * same strings and keys, with the fingers where a player would have them.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GraphNode } from '../../../engine/types';
import { pressKey, releaseKey } from '../../../core/coreKeys';
import { CORE_DRIVEN_KEY } from '../../../core/nodeKeys';
import { useStruck } from '../../../core/useStruck';
import { everyLiveInCard } from '../../../motion/live';
import { prefersReducedMotion } from '../../../motion/spring';
import { BodyMotion, type Body, type Grip, type Touch } from './body';
import { HEIGHT, WIDTH } from './drawing';
import { drawShapes, type Shape } from './shapes';
import { useHands } from './useHands';
import './KindToy.css';
import './PlayedBody.css';

/** A string that was plucked rings on when the hand has gone, for so many milliseconds. */
const RINGS_ON = 1600;
/** How near two places may be that a hand passes, in the drawing's units: nearer than two strings. */
const PASSES = 3;

const same = (a: Touch, b: Touch) => a.tone === b.tone && a.key === b.key;

export function PlayedBody({ node, body }: { node: GraphNode; body: Body }) {
    const svgRef = useRef<SVGSVGElement>(null);
    const motion = useMemo(() => new BodyMotion(body), [body]);
    const paths = useMemo(() => shapesOf(body, new BodyMotion(body)), [body]);
    const stop = useRef<(() => void) | null>(null);
    const show = useCallback(() => {
        stop.current ??= everyLiveInCard((seconds) => {
            const moving = motion.step(seconds);
            drawShapes(svgRef.current, shapesOf(body, motion));
            if (!moving) stop.current = null;
            return !moving;
        });
    }, [body, motion]);
    useEffect(() => drawShapes(svgRef.current, shapesOf(body, motion)), [body, motion]);

    const from = ((node.data as Record<string, unknown>)[CORE_DRIVEN_KEY] as Record<string, string> | undefined)?.notes;
    /** The keys a hand on this card holds or has left ringing, by their tone: a string has one note at a time. */
    const mine = useRef(new Map<number, { key: number; since: number; ends?: ReturnType<typeof setTimeout> }>());
    useStruck(node.id, from, useCallback((key: number, velocity: number) => {
        motion.on(key, velocity);
        show();
    }, [motion, show]), useCallback((held: readonly number[]) => {
        motion.only([...held, ...[...mine.current.values()].map(({ key }) => key)]);
        show();
    }, [motion, show]));

    const ends = useCallback((tone: number) => {
        const one = mine.current.get(tone);
        if (!one) return;
        clearTimeout(one.ends);
        mine.current.delete(tone);
        motion.off(one.key);
        releaseKey(node.id, one.key);
        show();
    }, [motion, node.id, show]);
    // What rings when the card goes is let go.
    useEffect(() => {
        const held = mine.current;
        return () => { for (const tone of [...held.keys()]) ends(tone); };
    }, [ends]);
    // Last: letting go is shown too, and nobody sees it any more.
    useEffect(() => () => { stop.current?.(); stop.current = null; }, [body, motion]);

    const grip = useRef<Grip>([]);
    const [name, setName] = useState('');
    const shows = (next: Grip) => {
        grip.current = next;
        setName(body.names?.(next) ?? '');
        motion.shows(next);
        show();
    };
    const { near, on } = useHands<Touch>({
        width: WIDTH, height: HEIGHT, passes: PASSES, same,
        under: ([x, y]) => {
            // On a string of its own the finger goes with the hand; a chord stays as it was put down.
            const held = body.strums ? grip.current : body.grip?.(x, y) ?? grip.current;
            return body.under(x, y, held);
        },
        over: ([x, y], playing) => {
            if (playing && body.strums) return;
            const next = body.grip?.(x, y);
            if (next) shows(next);
        },
        land: ({ tone, key, stop: at }, _, velocity) => {
            ends(tone);
            // Another tone may sound the same key: it is struck again.
            for (const [other, one] of mine.current) if (one.key === key) ends(other);
            mine.current.set(tone, { key, since: performance.now() });
            pressKey(node.id, key, velocity);
            motion.on(key, velocity, { tone, stop: at });
            show();
        },
        lift: ({ tone }) => {
            const one = mine.current.get(tone);
            if (!one) return;
            if (!body.rings) return ends(tone);
            one.ends = setTimeout(() => ends(tone), Math.max(0, one.since + RINGS_ON - performance.now()));
        },
    });

    return <svg
        ref={svgRef}
        className={`kind-toy is-cut played-body${near ? ' is-near' : ''}`}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="group"
        aria-label={`${node.id} to play`}
        data-played-body
        {...on}
        onPointerLeave={(event) => {
            on.onPointerLeave(event);
            if (mine.current.size === 0 || !event.buttons) { setName(''); motion.shows([]); show(); }
        }}
    >
        {paths.map(({ make }, i) => <path key={i} className={`kind-toy__${make}`} />)}
        {name && <text className="played-body__name" x={176} y={HEIGHT / 2 + 4} textAnchor="middle">{name}</text>}
    </svg>;
}

/** The body as it is now: nothing swings for who wants no motion, and what sounds is lit. */
function shapesOf(body: Body, { tones, stroke }: BodyMotion): Shape[] {
    if (!prefersReducedMotion()) return body.shapes(tones, stroke);
    return body.shapes(tones.map((tone) => ({ ...tone, swing: 0, wide: 0 })), 0);
}
