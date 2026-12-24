/** Lamps over a stage, each a beam of what it shows now. */

import { useRef } from 'react';
import { lampColours } from '../../core/lamps';
import { splitRef } from '../../core/protocol';
import { useCorePicture, useOnScreen } from '../../core/useCorePicture';
import './LampRow.css';

/** The longest side asked for: a light show has a pixel for each lamp. */
const SIDE = 64;
/** How often to look whether light that stands still moves again. */
const POLL_MS = 250;

/** `from` is the output the picture comes out of. */
export function LampRow({ from, lamps = 0, level = 1, label }: { from: string; lamps?: number; level?: number; label: string }) {
    const box = useRef<HTMLDivElement>(null);
    const visible = useOnScreen(box);
    const { state } = useCorePicture(from, { side: SIDE, node: splitRef(from)[0], poll: POLL_MS, visible });
    return <div ref={box} className="lamp-row" role="img" aria-label={label}>
        {state.picture && lampColours(state.picture, lamps, level).map((colour, lamp) => <span key={lamp} className="lamp-row__lamp" style={{ color: colour }} />)}
    </div>;
}
