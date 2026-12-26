/**
 * A string, like one on an instrument: at rest it has the shape of a word
 * said, so that it reads as a voice and not as a line; it is plucked
 * when touched, humming while an ask is at work, and moved by the person's
 * own voice while they talk. It is how the assistant is seen anywhere.
 */

import { useEffect, useRef } from 'react';
import { everyFrame, prefersReducedMotion } from '../../motion/spring';

type StrandMood = 'still' | 'working' | 'listening';

interface StrandProps {
    mood: StrandMood;
    /** How loud the voice is right now, 0 to 1. */
    level?: () => number;
    width?: number;
    height?: number;
    /** Changes when the string is plucked. */
    pluck?: number;
}

/** The ways the string swings: how many bellies, how fast, how soon it dies away. */
const SWINGS = [
    { bellies: 1, speed: 21, fade: 3.2 },
    { bellies: 2, speed: 34, fade: 4.4 },
    { bellies: 3, speed: 47, fade: 6 },
];
const POINTS = 72;
/** A longer string swings in more bellies, or it would only sag: so long is one. */
const BELLY = 34;
/** How soon the string has its new length, and its shape at rest. */
const GROWS = 14;

/** The shape at rest, -1 to 1: a few waves, highest in the middle. */
const spoken = (along: number) => 0.8 * Math.sin(Math.PI * along) ** 1.5 * Math.sin(Math.PI * 5 * along);

function pathOf(width: number, height: number, swings: readonly number[], time: number, rests: number): string {
    const middle = height / 2;
    const more = Math.max(0, Math.round(width / BELLY) - 1);
    let path = '';
    for (let i = 0; i <= POINTS; i++) {
        const along = i / POINTS;
        const sway = SWINGS.reduce((sum, swing, n) => sum + swings[n]! * Math.sin(Math.PI * (swing.bellies + more) * along) * Math.cos(swing.speed * time), rests * spoken(along));
        const y = middle + Math.max(-1, Math.min(1, sway)) * (middle - 1.5);
        path += `${i ? 'L' : 'M'}${(along * width).toFixed(1)} ${y.toFixed(2)}`;
    }
    return path;
}

export function Strand({ mood, level, width = 28, height = 20, pluck = 0 }: StrandProps) {
    const line = useRef<SVGPathElement>(null);
    const swings = useRef([0, 0, 0]);
    const time = useRef(0);
    /** It grows to a new length, and does not jump. */
    const long = useRef(width);
    /** How much of its shape at rest it has: none while it is at work or listens. */
    const rests = useRef(mood === 'still' ? 1 : 0);
    const heard = useRef(level);
    useEffect(() => {
        heard.current = level;
    }, [level]);

    useEffect(() => {
        if (prefersReducedMotion()) {
            rests.current = mood === 'still' ? 1 : 0;
            line.current?.setAttribute('d', pathOf(width, height, [0, 0, 0], 0, rests.current));
            return;
        }
        if (pluck) swings.current = [0.75, 0.35, 0.2];
        return everyFrame((seconds) => {
            time.current += seconds;
            long.current += (width - long.current) * (1 - Math.exp(-GROWS * seconds));
            const shape = mood === 'still' ? 1 : 0;
            rests.current += (shape - rests.current) * (1 - Math.exp(-GROWS * seconds));
            const grown = Math.abs(width - long.current) < 0.5 && Math.abs(shape - rests.current) < 0.01;
            const now = swings.current;
            const voice = mood === 'still' ? 0 : (heard.current?.() ?? 0) * 1.4;
            const drive = mood === 'listening' ? Math.min(1, 0.08 + voice) : mood === 'working' ? Math.min(1, Math.max(0.34 + 0.1 * Math.sin(time.current * 2.3), voice)) : 0;
            for (let n = 0; n < now.length; n++) {
                const share = mood === 'listening' ? [0.6, 0.55, 0.4][n]! : [0.8, 0.45, 0][n]!;
                now[n] = Math.max(now[n]! * Math.exp(-SWINGS[n]!.fade * seconds), drive * share);
            }
            const still = mood === 'still' && grown && now.every((swing) => swing < 0.01);
            line.current?.setAttribute('d', pathOf(grown ? width : long.current, height, still ? [0, 0, 0] : now, time.current, grown ? shape : rests.current));
            return still;
        });
    }, [mood, pluck, width, height]);

    return (
        <svg className="ask-strand" data-mood={mood} width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
            <path ref={line} d={pathOf(width, height, [0, 0, 0], 0, mood === 'still' ? 1 : 0)} />
        </svg>
    );
}
