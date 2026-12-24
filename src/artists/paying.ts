/** What a person says of the artists they play: a page of theirs, that they paid them, and the amount to share. Kept here for every project. */

import { get, update } from 'idb-keyval';
import { create } from 'zustand';
import { kept } from './places';
import { monthOf } from './plays';

interface Paying {
    /** By `artistKey`: the page a person gave for them. */
    pages: Readonly<Record<string, string>>;
    /** When they were paid last, by `artistKey`. */
    paid: Readonly<Record<string, number>>;
    /** As it is typed. */
    amount: string;
}
const NOTHING: Paying = { pages: {}, paid: {}, amount: '' };
export const usePaying = create<Paying>(() => NOTHING);

const MINE = ':mine';
let loaded: Promise<void> | null = null;
export const loadPaying = (): Promise<void> => (loaded ??= get<Paying>(MINE, kept).then((had) => { if (had) usePaying.setState(had); }, (error: unknown) => console.error('[paying] not read:', error)));

/** Change what is kept, on top of what another tab may have said. */
function say(change: (had: Paying) => Paying): void {
    usePaying.setState(change);
    update<Paying>(MINE, (had) => change({ ...NOTHING, ...had }), kept).catch((error: unknown) => console.error('[paying] not kept:', error));
}
const put = <T>(all: Readonly<Record<string, T>>, key: string, value: T | null): Record<string, T> => {
    const { [key]: _, ...others } = all;
    return value === null ? others : { ...others, [key]: value };
};

export const sayPage = (key: string, url: string | null) => say((had) => ({ ...had, pages: put(had.pages, key, url) }));
export const sayPaid = (key: string, at: number | null) => say((had) => ({ ...had, paid: put(had.paid, key, at) }));
export const sayAmount = (amount: string) => say((had) => ({ ...had, amount }));

/** Whether an artist was paid in the months that begin with `since`. */
export const wasPaid = (at: number | undefined, since: string): boolean => at !== undefined && monthOf(new Date(at)).startsWith(since);
/** `20`, `20.50` or `20,50` as a number, 0 for anything else. */
export const amountOf = (typed: string): number => (/^\s*\d+([.,]\d{1,2})?\s*$/.test(typed) ? Number(typed.replace(',', '.')) : 0);
