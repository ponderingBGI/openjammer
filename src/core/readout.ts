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
    // Bytes are said as `bytes <n> bytes`: their size is what a person reads.
    const bytes = /^\S+ (\d+) bytes$/.exec(value);
    if (bytes) return size(Number(bytes[1]));
    return value;
}

function size(n: number): string {
    if (n === 0) return 'empty';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
    return `${(n / 1024 / 1024).toFixed(1)} MiB`;
}

/** Whether an output is a level a meter should draw. */
export const isLevel = (port: KindPort) => port.type === 'number' && port.name === 'level';
