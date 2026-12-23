import type { PortDefinition } from '../../engine/types';
import { noteLabel } from './noteNames';

/** One output port per control. No positions: they are read from the DOM. */
const port = (id: string, name = id): PortDefinition => ({ id, name, type: 'control', direction: 'output' });

const numbered = (kind: string, count: number) => Array.from({ length: count }, (_, i) => port(`${kind}-${i + 1}`));

/** The Arturia MiniLab 3's ports: 25 keys (C3 to C5), 8 pads, 8 knobs, 4 faders and 2 touch strips. */
export const MINILAB3_PORTS: PortDefinition[] = [
    ...Array.from({ length: 25 }, (_, i) => port(`key-${48 + i}`, noteLabel(48 + i))),
    ...numbered('pad', 8),
    ...numbered('knob', 8),
    ...numbered('fader', 4),
    port('pitch-bend'),
    port('mod-wheel'),
];
