/** How a face reads out what an output holds. */

import { digits } from '../components/params/paramModel';
import { choiceAt, portWords } from './portWords';
import { unquoteText, type KindPort } from './protocol';

/** A value said by the engine, as a person reads it. */
export function readout(port: KindPort, value: string | undefined): string {
    if (value === undefined) return '–';
    if (port.type === 'number') {
        const n = Number(value);
        if (!Number.isFinite(n)) return value;
        if (port.choices) return portWords(port.choices[choiceAt(port.choices, n)]!);
        return `${digits(n)}${port.unit ? ` ${port.unit}` : ''}`;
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

/** Whether what an output holds is nothing yet: an empty text, a picture of no size, no bytes. */
export const holdsNothing = (value: string | undefined): boolean => value === undefined || value === '' || value === '""' || value === 'nothing' || /^\S+ (0x0|0 bytes)$/.test(value);
