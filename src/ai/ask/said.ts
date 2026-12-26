/**
 * What was asked and what came of it, the latest last: what "louder" is about.
 * It is told to whoever does not know it, and stays when the app closes, so an
 * assistant that runs on another program from now on knows what was going on.
 */

import { useHistoryStore, wasUndone } from '../../store/historyStore';
import type { AskBefore } from './loop';

const KEPT = 'openjammer.assistant.said';
const MOST = 12;
/** So many asks without a note of it, and it is told to think of one. */
const NOTES_EVERY = 6;

/** `deed` is what all it changed is a part of in the history; gone with the page. */
type Said = AskBefore & { deed?: object };

let all: Said[] | undefined;
let sinceNote = 0;

function read(): Said[] {
    if (all) return all;
    try {
        const kept = JSON.parse(localStorage.getItem(KEPT) ?? '[]') as Said[];
        all = Array.isArray(kept) ? kept.filter((one) => typeof one?.words === 'string' && typeof one.answer === 'string' && Array.isArray(one.touched)) : [];
    } catch {
        all = [];
    }
    return all;
}

const same = ({ words, answer }: AskBefore) => `${words}\n${answer}`;

const now = (): Said[] => read().map((one) => ({ ...one, undone: one.undone || (one.deed !== undefined && wasUndone(one.deed)) }));

export const saidBefore = (): AskBefore[] => now().map(({ deed: _, ...one }) => one);

/** Something was asked and is done, in the conversation called `where` when that goes on. `told` is how it stood as that one was asked. */
export function nowSaid(one: Said, told: readonly AskBefore[] = []): void {
    const undone = new Map(told.map((before) => [same(before), before.undone]));
    const before = read().map((old) => (old.in === one.in && undone.has(same(old)) ? { ...old, toldUndone: undone.get(same(old)) } : old));
    all = [...before, one].slice(-MOST);
    sinceNote++;
    write();
}

function write(): void {
    const kept = JSON.stringify(saidBefore());
    if (kept !== localStorage.getItem(KEPT)) localStorage.setItem(KEPT, kept);
}
// What they take back is so after a new start too, when nobody can tell any more by the history.
useHistoryStore.subscribe(({ cursor }, before) => {
    if (cursor !== before.cursor && all?.some(({ deed }) => deed)) write();
});

/** It kept a note. */
export const noteKept = (): void => void (sinceNote = 0);

/** Whether it is time to think of a note; said once, it is asked again only later. */
export function noteIsDue(): boolean {
    if (sinceNote < NOTES_EVERY) return false;
    sinceNote = 0;
    return true;
}

/** All of it is past. */
export function nothingSaid(): void {
    all = [];
    sinceNote = 0;
    localStorage.removeItem(KEPT);
}
