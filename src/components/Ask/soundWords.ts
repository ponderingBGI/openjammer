/**
 * What a sound is asked to be, in words that are not its name: "loops",
 * "single hits", "120 bpm", "in am". They stand among the other words of the
 * search ("drum loops 120 bpm"), and those there is a choice of are offered to
 * press.
 */

import { readKey } from '../../core/songKeys';
import { keyOf, tagChoices, type ShelfRow, type TagChoice } from '../Library/shelf';

/** How far a tempo may be off and still go with another, as a part of it. */
const TEMPO_OFF = 0.03;
/** Shorter than this it is one hit; longer than that no loop. In seconds. */
const [HIT_MAX, LOOP_MAX] = [2, 60];
/** How far from whole bars a loop may end, as a part of a bar. */
const BAR_OFF = 0.04;
/** The most words that stand over the list. */
const WORDS_MAX = 12;

/** It is called one, or goes round in whole bars of its tempo. */
export function isLoop({ found, seconds = 0, bpm }: ShelfRow): boolean {
    if (/\bloops?\b/.test(found.replaceAll('_', ' '))) return true;
    if (!bpm || seconds >= LOOP_MAX) return false;
    const bars = (seconds * bpm) / 240;
    return Math.round(bars) > 0 && Math.abs(bars - Math.round(bars)) < BAR_OFF;
}
const isHit = (row: ShelfRow): boolean => row.seconds !== undefined && row.seconds > 0 && row.seconds < HIT_MAX && !isLoop(row);
const goesWith = (tempo: number) => ({ bpm }: ShelfRow): boolean => bpm !== undefined && Math.abs(bpm / tempo - 1) <= TEMPO_OFF;

type Asks = (row: ShelfRow) => boolean;
const WAYS: readonly { said: RegExp; asks: (...found: string[]) => Asks | undefined }[] = [
    { said: /\bloops\b/, asks: () => isLoop },
    { said: /\b(?:single hits?|one[- ]?shots?|hits)\b/, asks: () => isHit },
    { said: /\b(\d{2,3})\s?bpm\b/, asks: (tempo) => goesWith(Number(tempo)) },
    { said: /\bin ([a-g][#b]?m?|\d{1,2}[ab])(?=\s|$)/, asks: (name) => { const key = readKey(name!); return key ? (row) => row.key === key : undefined; } },
];

/** The words that are looked for in names, and what else is asked of a sound. */
export function soundAsked(words: string): { words: string; asks: Asks | undefined } {
    const all: Asks[] = [];
    let left = words.toLowerCase();
    for (const { said, asks } of WAYS) {
        const found = said.exec(left);
        const one = found && asks(...found.slice(1));
        if (!one) continue;
        all.push(one);
        left = left.replace(found[0], ' ');
    }
    return { words: left.replace(/\s+/g, ' ').trim(), asks: all.length ? (row) => all.every((one) => one(row)) : undefined };
}

export interface SoundWord extends TagChoice {
    /** What it writes. */
    says: string;
}

/** The words that make what is shown fewer: what a sound is, what goes with the song, and the person's own tags. */
export function soundWords(shown: readonly ShelfRow[], said: string, song: { tempo?: number; key?: string }): SoundWord[] {
    const tempo = song.tempo && Math.round(song.tempo);
    const ways = [
        { name: 'Loops', says: 'loops' }, { name: 'Single hits', says: 'single hits' },
        ...(tempo ? [{ name: 'Song’s tempo', says: `${tempo} bpm` }] : []), ...(song.key ? [{ name: 'Song’s key', says: `in ${song.key.toLowerCase()}` }] : []),
    ].flatMap(({ name, says }) => {
        const pressed = ` ${said} `.includes(` ${says} `);
        const { asks } = soundAsked(says);
        const count = pressed || !asks ? 0 : shown.filter(asks).length;
        return pressed || (count > 0 && count < shown.length) ? [{ key: says, name, says, pressed }] : [];
    });
    const { words } = soundAsked(said);
    const tags = tagChoices(shown, words.split(' ').filter(Boolean).map(keyOf).filter((word) => shown.some(({ keys }) => keys.has(word))), new Set())
        .filter(({ name }) => !soundAsked(name).asks).map((tag) => ({ ...tag, name: tag.name[0]!.toUpperCase() + tag.name.slice(1), says: tag.name.toLowerCase() }));
    return [...ways, ...tags].slice(0, WORDS_MAX);
}
