/**
 * The light between an ask and the nodes it is about: a thread from where it
 * was asked to each node, and a glow around the node. It follows the nodes as
 * the canvas moves, and is drawn only while there is something to show.
 */

import { useEffect, useRef } from 'react';
import { nodeOnScreen } from './onScreen';
import { everyFrame, prefersReducedMotion } from '../../motion/spring';

export interface AskLine {
    /** The node it leads to. */
    node: string;
    /** Where it starts, in screen points; null for a glow without a thread. */
    from: () => { x: number; y: number } | null;
    /** `about`: what a question is about. `working`: being changed, light runs along the thread. */
    mood: 'about' | 'working';
}

export function AskLines({ lines }: { lines: readonly AskLine[] }) {
    const layer = useRef<SVGSVGElement>(null);
    const drawn = useRef(lines);
    useEffect(() => {
        drawn.current = lines;
    }, [lines]);

    const any = lines.length > 0;
    useEffect(() => {
        if (!any) return;
        const still = prefersReducedMotion();
        let time = 0;
        return everyFrame((seconds) => {
            time += seconds;
            const groups = layer.current?.children;
            drawn.current.forEach((line, i) => {
                const group = groups?.[i] as SVGGElement | undefined;
                if (!group) return;
                const node = nodeOnScreen(line.node);
                const from = line.from();
                group.style.visibility = node ? '' : 'hidden';
                if (!node) return;
                const [glow, thread, light] = group.children as unknown as SVGElement[];
                glow!.setAttribute('x', String(node.left - 4));
                glow!.setAttribute('y', String(node.top - 4));
                glow!.setAttribute('width', String(node.width + 8));
                glow!.setAttribute('height', String(node.height + 8));
                if (!from) return;
                // To the nearest place on the node's edge, hanging a little, like a string would.
                const to = { x: Math.max(node.left + 14, Math.min(node.right - 14, from.x)), y: Math.max(node.top, Math.min(node.bottom, from.y)) };
                const far = Math.hypot(to.x - from.x, to.y - from.y);
                const sway = still ? 0 : Math.sin(time * 3.1 + i) * Math.min(6, far / 40);
                const path = `M${from.x} ${from.y}Q${(from.x + to.x) / 2 + sway} ${(from.y + to.y) / 2 + Math.min(40, far / 7) + sway} ${to.x} ${to.y}`;
                thread!.setAttribute('d', path);
                light!.setAttribute('d', path);
                light!.style.strokeDashoffset = String(1 - ((time * 0.9 + i * 0.3) % 1.3));
            });
            return false;
        });
    }, [any]);

    if (!any) return null;
    return (
        <svg ref={layer} className="ask-lines" aria-hidden="true">
            {lines.map((line, i) => (
                <g key={`${line.node}:${i}`} data-mood={line.mood}>
                    <rect className="ask-lines__glow" rx="18" />
                    <path className="ask-lines__thread" />
                    <path className="ask-lines__light" pathLength="1" />
                </g>
            ))}
        </svg>
    );
}
