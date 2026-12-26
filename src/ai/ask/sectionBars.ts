/** Sections by name where a line of music asks for bars: `clear lead Verse` is `clear lead 1 8`. */

import { plainName } from '../../song/goTo';
import { sectionSpans } from '../../song/sections';
import { arrangementLengthTicks, barOf, timebase } from '../../song/time';
import type { Arrangement } from '../../song/types';

export interface NamedBars {
    name: string;
    first: number;
    last: number;
}

export function barsOfSections(song: Arrangement | null): NamedBars[] {
    if (!song) return [];
    const tb = timebase(song);
    return sectionSpans(song.locations ?? [], arrangementLengthTicks(song)).map(({ location, fromTick, toTick }) => ({ name: location.name, first: barOf(tb, fromTick), last: barOf(tb, toTick - 1) }));
}

/** The section that words begin with, its name as long as it goes, and how many words that is; or why it is none. */
export function sectionAt(words: readonly string[], sections: readonly NamedBars[]): { bars: NamedBars; words: number } | string {
    for (let count = words.length; count > 0; count--) {
        const said = words.slice(0, count).join(' ').toLowerCase();
        const exact = sections.filter(({ name }) => name.toLowerCase() === said);
        const found = exact.length ? exact : sections.filter(({ name }) => plainName(name).toLowerCase() === said);
        if (found.length === 1) return { bars: found[0]!, words: count };
        if (found.length) return `there are several of that name: ${found.map(({ name, first, last }) => `${name} is bars ${first} to ${last}`).join(', ')}`;
    }
    return `there is no section ${words[0]}${sections.length ? `; there are ${sections.map(({ name }) => name).join(', ')}` : ', and no other: a section is made with section <first bar> <last bar> <Name>'}`;
}

/** The bars some words are about, first and last: `5`, `5 8`, `5-8` or a section; or why they are none. */
export function barsAsked(said: string, sections: readonly NamedBars[]): [number, number] | string {
    const [, first, last = first] = /^([1-9]\d{0,4})(?:\s*(?:-|to|\s)\s*([1-9]\d{0,4}))?$/.exec(said) ?? [];
    if (first) return Number(first) <= Number(last) ? [Number(first), Number(last)] : `${said}: the first bar comes after the last`;
    const words = said.split(/\s+/);
    const found = sectionAt(words, sections);
    return typeof found === 'string' ? found : found.words < words.length ? `${said} is neither bars, like 5 8, nor a section` : [found.bars.first, found.bars.last];
}

/** Where in a line bars are asked for: a stretch, or the bar one begins in. */
function askedIn(words: readonly string[]): { at: number; whole: boolean }[] {
    const after = (what: RegExp) => words.flatMap((word, i) => (i && what.test(word) ? [{ at: i + 1, whole: false }] : []));
    switch (words[0]) {
        case 'notes':
        case 'chords':
        case 'drums': return [{ at: 2, whole: false }];
        case 'play': return [{ at: 1, whole: false }];
        case 'loop': return [{ at: 1, whole: true }];
        case 'clear': return [{ at: 2, whole: true }];
        case 'take': return [{ at: 3, whole: true }];
        case 'bars': return [{ at: 1, whole: true }, ...after(/^(copy|move)$/)];
        case 'chosen': return after(/^(copy|move)$/);
        case 'record': return after(/^from$/);
        default: return [];
    }
}

/** A line with the bars in place of the names of sections, or why one is none. */
export function withBars(line: string, sections: readonly NamedBars[]): { line: string } | { refused: string } {
    const words = line.trim().split(/\s+/);
    for (const { at, whole } of askedIn(words).reverse()) {
        if (!/^[^\d\s|#]/.test(words[at] ?? '') || /^(from|off)$/.test(words[at]!)) continue;
        const found = sectionAt(words.slice(at), sections);
        if (typeof found === 'string') return { refused: found };
        words.splice(at, found.words, ...(whole ? [`${found.bars.first}`, `${found.bars.last}`] : [`${found.bars.first}`]));
    }
    return { line: words.join(' ') };
}
