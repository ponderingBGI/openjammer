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

/** Word-boundary match for "loop"/"loops" treating `_` as a separator (matches `/\bloops?\b/` on `replaceAll('_', ' ')` without allocating). */
const LOOP_WORD = /(?:^|[^a-zA-Z0-9])loops?(?:$|[^a-zA-Z0-9])/;

/** It is called one, or goes round in whole bars of its tempo. */
export function isLoop({ found, seconds = 0, bpm }: ShelfRow): boolean {
    if (LOOP_WORD.test(found)) return true;
    if (!bpm || seconds >= LOOP_MAX) return false;
    const bars = (seconds * bpm) / 240;
    return Math.round(bars) > 0 && Math.abs(bars - Math.round(bars)) < BAR_OFF;
}
const isHitWithLoop = (row: ShelfRow, loop: boolean): boolean => row.seconds !== undefined && row.seconds > 0 && row.seconds < HIT_MAX && !loop;
const isHit = (row: ShelfRow): boolean => isHitWithLoop(row, isLoop(row));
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
    const padded = ` ${said} `;
    const tempoSays = tempo ? `${tempo} bpm` : undefined;
    const keySays = song.key ? `in ${song.key.toLowerCase()}` : undefined;
    const tempoAsks = tempoSays ? soundAsked(tempoSays).asks : undefined;
    const keyAsks = keySays ? soundAsked(keySays).asks : undefined;
    const specs: Array<{ name: string; says: string; kind: 'loop' | 'hit' | 'fn'; asks?: Asks; pressed: boolean }> = [
        { name: 'Loops', says: 'loops', kind: 'loop', pressed: padded.includes(' loops ') },
        { name: 'Single hits', says: 'single hits', kind: 'hit', pressed: padded.includes(' single hits ') },
    ];
    if (tempoSays) {
        specs.push({ name: 'Song’s tempo', says: tempoSays, kind: 'fn', asks: tempoAsks, pressed: padded.includes(` ${tempoSays} `) });
    }
    if (keySays) {
        specs.push({ name: 'Song’s key', says: keySays, kind: 'fn', asks: keyAsks, pressed: padded.includes(` ${keySays} `) });
    }

    // Track whether each unpressed facet splits `shown` (has >=1 match AND >=1 non-match),
    // exiting as soon as all undecided facets are resolved instead of filtering the full list 4x.
    const bitTrue = new Uint8Array(specs.length);
    const bitFalse = new Uint8Array(specs.length);
    let remaining = 0;
    const undecided: number[] = [];
    for (let i = 0; i < specs.length; i++) {
        const spec = specs[i]!;
        if (spec.pressed) continue;
        if (spec.kind === 'fn' && !spec.asks) continue;
        undecided.push(i);
        remaining++;
    }
    if (remaining > 0 && shown.length > 1) {
        for (let r = 0; r < shown.length && remaining > 0; r++) {
            const row = shown[r]!;
            let loopCached: boolean | undefined;
            for (let u = 0; u < undecided.length; u++) {
                const i = undecided[u]!;
                if (bitTrue[i] && bitFalse[i]) continue;
                const spec = specs[i]!;
                let matches = false;
                if (spec.kind === 'loop') {
                    loopCached ??= isLoop(row);
                    matches = loopCached;
                } else if (spec.kind === 'hit') {
                    loopCached ??= isLoop(row);
                    matches = isHitWithLoop(row, loopCached);
                } else {
                    matches = spec.asks!(row);
                }
                if (matches) bitTrue[i] = 1;
                else bitFalse[i] = 1;
                if (bitTrue[i] && bitFalse[i]) remaining--;
            }
        }
    }

    const ways: SoundWord[] = [];
    for (let i = 0; i < specs.length; i++) {
        const { name, says, pressed } = specs[i]!;
        if (pressed || (bitTrue[i] && bitFalse[i])) {
            ways.push({ key: says, name, says, pressed });
        }
    }

    const { words } = soundAsked(said);
    const rawKeys = words ? words.split(' ').filter(Boolean).map(keyOf) : [];
    const pressedTags: string[] = [];
    if (rawKeys.length && shown.length) {
        const foundKeys = new Set<string>();
        const uniqueCount = new Set(rawKeys).size;
        for (let r = 0; r < shown.length && foundKeys.size < uniqueCount; r++) {
            const keys = shown[r]!.keys;
            for (let k = 0; k < rawKeys.length; k++) {
                const w = rawKeys[k]!;
                if (!foundKeys.has(w) && keys.has(w)) foundKeys.add(w);
            }
        }
        for (let k = 0; k < rawKeys.length; k++) {
            if (foundKeys.has(rawKeys[k]!)) pressedTags.push(rawKeys[k]!);
        }
    }
    const tags = tagChoices(shown, pressedTags, new Set())
        .filter(({ name }) => !soundAsked(name).asks)
        .map((tag) => ({ ...tag, name: tag.name[0]!.toUpperCase() + tag.name.slice(1), says: tag.name.toLowerCase() }));
    return [...ways, ...tags].slice(0, WORDS_MAX);
}
