import type { CSSProperties } from 'react';
import './Letter.css';

/** The letter that hits what it stands on, as the cap of its key: they land one after the other, in the order the keys lie (`at`). */
export function Letter({ letter, at, x, y }: { letter: string; at: number; x: number; y: number }) {
    return <g className="key-letter" transform={`translate(${x} ${y})`} aria-hidden="true">
        <g className="key-letter__cap" style={{ '--at': at } as CSSProperties}>
            <rect x={-7} y={-7} width={14} height={14} rx={4} />
            <text y={0.5}>{letter}</text>
        </g>
    </g>;
}
