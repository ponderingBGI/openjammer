/**
 * The card of a drum kit (`instrument.drums`, `instrument.drum-machine`, `audio.drums`): a kit seen from above that is played by hitting it
 * (`kit.ts`). It is louder in the middle, a snare has its rim, a hi-hat is open
 * at its edge and a ride has its bell, and a hand that slides over the kit
 * strikes what it comes to. What the keys, the song or a cable plays is seen on
 * the same drums.
 */

import { memo, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { GraphNode } from '../../../engine/types';
import { pressKey, releaseKey } from '../../../core/coreKeys';
import { CORE_DRIVEN_KEY } from '../../../core/nodeKeys';
import { useStruckBy } from '../../../core/keysOnDrums';
import { DRUM_KIT } from '../../../core/recorded';
import { useStruck } from '../../../core/useStruck';
import { everyLiveInCard } from '../../../motion/live';
import { prefersReducedMotion } from '../../../motion/spring';
import { useDialled } from '../useDialled';
import { KIT, KIT_HEIGHT, KIT_WIDTH, KitMotion, leaning, letterAt, pieceOf, recordedKey, recordedPieceOf, under as placeUnder, type Piece } from './kit';
import { Letter } from './Letter';
import { put, putStyle } from './put';
import { useHands } from './useHands';
import './DrumKit.css';

type Under = NonNullable<ReturnType<typeof placeUnder>>;

/** The parts of a drum on the page, found once: it is drawn anew each frame while it rings. */
interface Parts {
    group: SVGGElement | null;
    moves: Element | null;
    ripple: Element | null;
    dome: Element | null;
    left: Element | null;
    right: Element | null;
}

export const DrumKit = memo(function DrumKit({ node, kind }: { node: GraphNode; kind: string }) {
    const recorded = kind === DRUM_KIT.kind;
    /** How long it rings, by the name each kind has for it. */
    const rings = recorded ? 'release' : 'decay';
    const data = node.data as Record<string, unknown>;
    const from = (data[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>;
    const tune = useDialled(node.id, 'tune', from.tune, Number(data.tune ?? 0)).value;
    const decay = useDialled(node.id, rings, from[rings], Number(data[rings] ?? 1)).value;

    const letters = useStruckBy(node.id);

    const svgRef = useRef<SVGSVGElement>(null);
    const drums = useRef<Parts[]>([]);
    const motion = useRef(new KitMotion());
    const stop = useRef<(() => void) | null>(null);
    const longer = useRef(decay);
    const size = useRef(1);
    useLayoutEffect(() => {
        const svg = svgRef.current;
        drums.current = svg
            ? KIT.map((one) => {
                const group = svg.querySelector<SVGGElement>(`[data-drum="${one.name}"]`);
                return {
                    group,
                    moves: group?.querySelector('[data-part="moves"]') ?? null,
                    ripple: group?.querySelector('[data-part="ripple"]') ?? null,
                    dome: group?.querySelector('[data-part="dome"]') ?? null,
                    left: group?.querySelector('[data-part="left"]') ?? null,
                    right: group?.querySelector('[data-part="right"]') ?? null,
                };
            })
            : [];
    }, []);
    useEffect(() => {
        longer.current = decay;
        // A smaller drum sounds higher.
        size.current = 1 - tune * 0.008;
        draw(drums.current, motion.current, size.current);
    }, [decay, tune]);
    useEffect(() => () => stop.current?.(), []);

    const strike = useCallback((piece: number, edge: boolean, velocity: number, at?: readonly [number, number]) => {
        motion.current.hit(piece, edge, velocity, longer.current, at);
        draw(drums.current, motion.current, size.current);
        stop.current ??= everyLiveInCard((seconds) => {
            const moving = motion.current.step(seconds);
            draw(drums.current, motion.current, size.current);
            if (!moving) stop.current = null;
            return !moving;
        });
    }, []);
    useStruck(node.id, from.notes, useCallback((key: number, velocity: number) => {
        const shown = recorded ? recordedPieceOf(key) : pieceOf(key);
        if (shown) strike(shown.piece, shown.edge, velocity);
    }, [recorded, strike]));
    const { near, on } = useHands<Under>({
        width: KIT_WIDTH, height: KIT_HEIGHT,
        same: (a, b) => a.piece === b.piece && a.key === b.key,
        under: (at) => {
            const one = placeUnder(...at);
            return one && recorded ? { ...one, key: recordedKey(one.key) } : one;
        },
        land: ({ piece, edge, key }, [x, y], velocity) => {
            const one = KIT[piece]!;
            // Another finger may hold it: a drum that is hit again starts again.
            releaseKey(node.id, key);
            pressKey(node.id, key, velocity);
            strike(piece, edge, velocity, [(x - one.x) / one.r, (y - one.y) / one.r]);
        },
        lift: ({ key }) => releaseKey(node.id, key),
    });

    return <svg
        ref={svgRef}
        className={`drum-kit${near ? ' is-near' : ''}`}
        viewBox={`0 0 ${KIT_WIDTH} ${KIT_HEIGHT}`}
        role="group"
        aria-label={`${node.id} kit`}
        {...on}
    >
        <defs>
            {KIT.map((one, i) => one.make === 'skin' && <clipPath key={i} id={`${node.id}-skin-${i}`}><circle r={one.r * 0.86} /></clipPath>)}
        </defs>
        {KIT.map((one, i) => <g key={one.name} data-drum={one.name} role="button" aria-label={one.name} className={`drum-kit__piece is-${one.make}${near?.piece === i ? near.edge ? ' is-near-edge' : ' is-near-middle' : ''}`}>
            <Shape one={one} skin={`${node.id}-skin-${i}`} />
        </g>)}
        {letters && [...letters].map(([key, letter], at) => <Letter key={key} letter={letter} at={at} {...letterAt(key)} />)}
    </svg>;
});

/** The light on lathed metal: two wedges across from each other. */
function sheen(r: number): string {
    const wedge = (from: number, to: number) => `M0 0L${(Math.cos(from) * r).toFixed(1)} ${(Math.sin(from) * r).toFixed(1)}A${r} ${r} 0 0 1 ${(Math.cos(to) * r).toFixed(1)} ${(Math.sin(to) * r).toFixed(1)}Z`;
    return wedge(-1.25, -0.65) + wedge(Math.PI - 1.25, Math.PI - 0.65);
}

/** The parts `draw` moves carry `data-part`. */
function Shape({ one, skin }: { one: Piece; skin: string }) {
    const { r } = one;
    switch (one.make) {
        case 'skin':
            return <g data-part="moves">
                <circle className="drum-kit__hoop" r={r} />
                <circle className="drum-kit__skin" r={r * 0.86} />
                {one.inner && <circle className="drum-kit__groove" r={r * one.inner} />}
                <circle data-part="lit" className="drum-kit__lit" r={r * 0.86} />
                <g clipPath={`url(#${skin})`}><circle data-part="ripple" className="drum-kit__ripple" /></g>
            </g>;
        case 'cymbal':
            return <>
                {/* The lower cymbal of a hi-hat, and the shadow of one that hangs alone. */}
                <circle className="drum-kit__under" cx={one.x + 1.5} cy={one.y + 3} r={r} />
                <g data-part="moves">
                    <circle className="drum-kit__metal" r={r} />
                    <path className="drum-kit__sheen" d={sheen(r)} />
                    <circle className="drum-kit__groove" r={r * 0.82} />
                    <circle className={one.edge === 46 ? 'drum-kit__zone' : 'drum-kit__groove'} r={r * (one.edge === 46 ? one.inner! : 0.6)} />
                    <circle data-part="lit" className="drum-kit__lit" r={r} />
                </g>
                <circle data-part="dome" className="drum-kit__dome" r={r * 0.24} />
            </>;
        case 'hands':
            return <g data-part="moves">
                <rect data-part="left" className="drum-kit__hand" x={-r * 0.55} y={-r * 0.8} width={r * 1.1} height={r * 1.6} rx={r * 0.55} />
                <rect data-part="right" className="drum-kit__hand" x={-r * 0.55} y={-r * 0.8} width={r * 1.1} height={r * 1.6} rx={r * 0.55} />
            </g>;
        case 'egg':
            return <g data-part="moves">
                <ellipse className="drum-kit__hand" rx={r * 0.74} ry={r} />
                <ellipse data-part="lit" className="drum-kit__lit" rx={r * 0.74} ry={r} />
            </g>;
    }
}

/** Put the kit on the screen as it is now. */
function draw(kit: readonly Parts[], motion: KitMotion, size: number): void {
    if (!kit.length) return;
    const still = prefersReducedMotion();
    for (let i = 0; i < KIT.length; i++) {
        const one = KIT[i]!;
        const parts = kit[i];
        if (!parts?.group) continue;
        const { group, moves } = parts;
        const now = motion.pieces[i]!;
        const swing = still ? 0 : now.swing;
        putStyle(group, '--lit', now.lit.toFixed(3));
        switch (one.make) {
            case 'skin': {
                put(moves, 'transform', `translate(${one.x} ${one.y}) scale(${(size * (1 - swing)).toFixed(4)})`);
                put(parts.ripple, 'cx', String(now.at[0] * one.r));
                put(parts.ripple, 'cy', String(now.at[1] * one.r));
                put(parts.ripple, 'r', String(still ? 0 : now.ripple * one.r * 1.7));
                putStyle(group, '--ripple', (1 - now.ripple).toFixed(3));
                break;
            }
            case 'cymbal': {
                const { disc, dome } = leaning(one, { ...now, swing });
                put(moves, 'transform', disc);
                put(parts.dome, 'transform', `translate(${dome[0].toFixed(2)} ${dome[1].toFixed(2)})`);
                break;
            }
            case 'hands': {
                // Apart, and together with the clap.
                const apart = Math.max(0, 1 - Math.abs(swing) * 1.8);
                put(moves, 'transform', `translate(${one.x} ${one.y})`);
                put(parts.left, 'transform', `translate(${(-2 - 4.5 * apart).toFixed(2)} 0) rotate(${(-8 - 14 * apart).toFixed(1)})`);
                put(parts.right, 'transform', `translate(${(2 + 4.5 * apart).toFixed(2)} 0) rotate(${(8 + 14 * apart).toFixed(1)})`);
                break;
            }
            case 'egg':
                put(moves, 'transform', `translate(${(one.x - swing * 4).toFixed(2)} ${(one.y - swing * 7).toFixed(2)}) rotate(${(-30 + swing * 26).toFixed(1)})`);
        }
    }
}
