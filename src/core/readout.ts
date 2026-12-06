/** How a face reads out what an output holds. */

import { unquoteText, type KindPort } from './protocol';

/** A value said by the engine, as a person reads it. */
export function readout(port: KindPort, value: string | undefined): string {
    if (value === undefined) return '–';
    if (port.type === 'number') {
        const n = Number(value);
        if (!Number.isFinite(n)) return value;
        const abs = Math.abs(n);
        return abs !== 0 && (abs < 0.01 || abs >= 100_000) ? n.toExponential(2) : String(Number(n.toPrecision(3)));
    }
    if (port.type === 'text' && value.startsWith('"')) return unquoteText(value);
    return value;
}

/** Whether an output is a level a meter should draw. */
export const isLevel = (port: KindPort) => port.type === 'number' && port.name === 'level';
