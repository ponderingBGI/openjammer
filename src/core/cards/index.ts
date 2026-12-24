/**
 * The files `cards/<kind>.ts`, found by their names: a new kind adds its own
 * and touches no other. The tables that came before (`liveFaces.ts`,
 * `kindWords.ts`, `KIND_NAMES` in `projection.ts` and others) read them too.
 */

import type { Card } from './card';

const CARDS = Object.entries(import.meta.glob<Card>('./*.*.ts', { eager: true, import: 'default' })).map(([file, card]) => [file.slice('./'.length, -'.ts'.length), card] as const);

/** One thing the cards say, by kind, for the kinds whose card says it. */
export function fromCards<T>(read: (card: Card) => T | undefined): Record<string, T> {
    return Object.fromEntries(CARDS.flatMap(([kind, card]) => {
        const said = read(card);
        return said === undefined ? [] : [[kind, said]];
    }));
}

/** The same for a list of ports, as a set. */
export const portsFromCards = (read: (card: Card) => readonly string[] | undefined): Record<string, ReadonlySet<string>> => fromCards((card) => {
    const ports = read(card);
    return ports && new Set(ports);
});
