/**
 * The few words a version's row says: when it was taken, and what changed
 * (or the step back it was). Kept out of the component so a test can read them.
 */

import type { WebVersionRow } from './webProjectStore';

/** A time as the list says it: the hour today, the day and hour before. */
export function versionTime(time: number, now = Date.now()): string {
    const date = new Date(time);
    const today = new Date(now);
    const clock = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    if (date.toDateString() === today.toDateString()) return clock;
    return `${date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${clock}`;
}

/** What a version's row says it holds, besides its name: what changed, or where it went back to. */
export function versionLabel(row: WebVersionRow, now = Date.now()): string {
    if (row.to !== undefined) return `Back to ${versionTime(row.to, now)}`;
    return row.more > 0 ? `${row.summary} +${row.more}` : row.summary;
}
