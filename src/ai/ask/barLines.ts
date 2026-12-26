/**
 * Lines of music that go bar by bar: chords by their names over one rhythm,
 * the drums of a beat as a grid, and `=2` for a bar that is the same as
 * another. Each comes to the notes a `notes` line writes.
 *
 *     chords keys 1 1.5!78 1!66 1.5!72 | Dm9 | Bbmaj7 | Fadd9 | C9sus
 *     drums beat 1 x8 | kick x--xx--- snare --x---x- hat xoxoxoxo
 */

import { chordNamed, CHORD_ENDINGS, voiced } from '../../music/chord';
import { barStart, barToTick, meterAt, type Timebase } from '../../song/time';
import type { ArrangementNote } from '../../song/types';

/** How hard a note is played when nothing says so. */
export const PLAIN = 96;

/** One or more keys struck together, or a rest, for so many beats; or a bar that is the same as another. */
export interface Struck {
    keys: number[];
    beats: number;
    vel: number;
    same?: number;
}

/** A chord of a bar: by name, or key for key, and how long and hard where that is said. */
interface NamedChord {
    name?: string;
    keys?: number[];
    beats?: number;
    vel?: number;
}

interface AtBar {
    track: string;
    bar: number;
    times: number;
}

export interface ChordsOp extends AtBar {
    op: 'chords';
    /** When they are struck in each bar; none for once, and held. */
    rhythm: Struck[];
    bars: ({ same: number } | { chords: NamedChord[] })[];
}

export interface DrumsOp extends AtBar {
    op: 'drums';
    bars: ({ same: number } | { hits: { key: number; grid: string }[] })[];
}

export const CHORDS_LINE = 'chords <track> <bar> [x<times>] [<beats>!<how hard> ... of every bar] | <chord> [<chord>] | =<bar> | ...';
export const DRUMS_LINE = 'drums <track> <bar> [x<times>] | <drum> x--o---- <drum> ... | =<bar> | ...';

/** How hard a hit of a grid is; anything else in it is none. */
const HITS: Readonly<Record<string, number>> = { X: 115, x: PLAIN, o: 60 };
const isGrid = (word: string) => /^[Xxo.-]+$/.test(word);

/** `=2`: the same as bar 2. */
export const sameAs = (word: string): number | undefined => {
    const bar = /^=([1-9]\d{0,4})$/.exec(word)?.[1];
    return bar === undefined ? undefined : Number(bar);
};

/** The words of a line in bars, and those before the first where there are such. */
function inBars(words: readonly string[]): { before: string[]; bars: string[][] } {
    const parts: string[][] = [[]];
    for (const word of words) if (word === '|') parts.push([]); else parts.at(-1)!.push(word);
    const [before = [], ...bars] = parts;
    if (bars.length && !bars.at(-1)!.length) bars.pop();
    return { before, bars };
}

interface Reads {
    keyOf: (word: string) => number | null;
    numberOf: (word: string) => number;
}

/** Read what stands behind `chords <track> <bar>`, or say why it is none; `null` when it has another shape. */
export function readChords(at: AtBar, words: readonly string[], { keyOf, numberOf }: Reads): ChordsOp | string | null {
    const { before, bars } = inBars(words);
    const beatsOf = (word: string): Struck | null => {
        const [, rest, long, hard] = /^(-:?)?(\d[\d./]*)(?:!(\d{1,3}))?$/.exec(word) ?? [];
        const beats = numberOf(long ?? '');
        return beats > 0 && !(Number(hard) > 127) ? { keys: rest ? [] : [0], beats, vel: Number(hard ?? PLAIN) } : null;
    };
    const rhythm = before.map(beatsOf);
    const isRhythm = rhythm.length > 0 && rhythm.every(Boolean);
    const op: ChordsOp = { op: 'chords', ...at, rhythm: isRhythm ? (rhythm as Struck[]) : [], bars: [] };
    for (const bar of isRhythm || !before.length ? bars : [before, ...bars]) {
        const same = bar.length === 1 ? sameAs(bar[0]!) : undefined;
        if (same) {
            op.bars.push({ same });
            continue;
        }
        const chords: NamedChord[] = [];
        for (const word of bar) {
            const [, what = '', long, hard] = /^([^:!]+)(?::([\d./]+))?(?:!(\d{1,3}))?$/.exec(word) ?? [];
            const beats = long === undefined ? undefined : numberOf(long);
            if ((beats !== undefined && !(beats > 0)) || Number(hard) > 127) return `${word}: a chord is like Dm9, Dm9:2 for two beats, or Dm9:2!80`;
            const said = { ...(beats ? { beats } : {}), ...(hard ? { vel: Number(hard) } : {}) };
            const [, name, exact] = /^(?:([^=]+)=)?(.+)$/.exec(what) ?? [];
            const keys = exact === '-' ? [] : exact!.split('+').map(keyOf);
            if (what === '-' || name !== undefined || (exact!.includes('+') && !keys.includes(null))) {
                if (keys.includes(null)) return `${word}: behind = stand the keys of the chord, like Dm9=F3+A3+C4+E4`;
                chords.push({ ...said, keys: keys as number[], ...(name ? { name } : {}) });
            } else if (chordNamed(what)) chords.push({ ...said, name: what });
            else return `${what} is no chord: it is a root and one of ${CHORD_ENDINGS.join(', ')}, or none for major, with /A for the bass; or its keys, Dm9=F3+A3+C4+E4`;
        }
        if (!chords.length) return null;
        op.bars.push({ chords });
    }
    return op.bars.length ? op : null;
}

/** The same for `drums <track> <bar>`. */
export function readDrums(at: AtBar, words: readonly string[], keyOf: Reads['keyOf']): DrumsOp | string | null {
    const { before, bars } = inBars(words);
    const op: DrumsOp = { op: 'drums', ...at, bars: [] };
    for (const bar of before.length ? [before, ...bars] : bars) {
        const same = bar.length === 1 ? sameAs(bar[0]!) : undefined;
        if (same) {
            op.bars.push({ same });
            continue;
        }
        const hits: { key: number; grid: string }[] = [];
        for (const word of bar) {
            // A grid may have spaces in it, one for each beat.
            if (hits.length && isGrid(word)) {
                hits.at(-1)!.grid += word;
                continue;
            }
            const key = keyOf(word);
            if (key === null) return `${word} is neither a drum nor its grid: hat xoxoxoxo is eighths in 4/4, x a hit, o a soft one, X an accent, - none`;
            hits.push({ key, grid: '' });
        }
        if (!hits.length || hits.some(({ grid }) => !grid)) return null;
        op.bars.push({ hits });
    }
    return op.bars.length ? op : null;
}

/** Notes at their places in the song, over what stretch, and what goes there first: all there is, or some keys. */
export interface Laid {
    notes: ArrangementNote[];
    start: number;
    end: number;
    instead: { from: number; to: number; keys?: ReadonlySet<number> }[];
}

/** The notes of a track in a bar of the song, for a bar that is the same. */
export type BarOf = (bar: number) => readonly ArrangementNote[];

/** What the bar `same` as another has, from the line itself where it wrote that, moved to begin at `tick`. */
export function sameBar(tb: Timebase, same: number, tick: number, first: number, last: number, laid: readonly ArrangementNote[], barOf: BarOf): ArrangementNote[] | string {
    const from = barToTick(tb, same);
    if (same >= first && same <= last && from >= tick) return `=${same} is the same as bar ${same}, and that comes later in this line`;
    const inLine = same >= first && same <= last;
    const there = inLine ? laid.filter((note) => note.tick >= from && note.tick < barToTick(tb, same + 1)) : barOf(same);
    return there.length || inLine ? there.map(({ durTick, pitch, vel, tick: at }) => ({ tick: Math.max(0, at - from + tick), durTick, pitch, vel })) : `there is nothing in bar ${same} for =${same} to be the same as`;
}

/** The chords or the drums of a line where they lie in the song. `before`: the chord that was struck last before it. */
export function layBars(tb: Timebase, op: ChordsOp | DrumsOp, barOf: BarOf, before?: readonly number[]): Laid | string {
    const notes: ArrangementNote[] = [];
    const instead: Laid['instead'] = [];
    const last = op.bar + op.times * op.bars.length - 1;
    /** The chords the line spelled out itself go by their names from there on. */
    const spelt = new Map<string, number[]>();
    let near = before;
    const rhythm = op.op === 'chords' ? op.rhythm : [];
    for (let bar = op.bar; bar <= last; bar++) {
        const at = barToTick(tb, bar);
        const { ticksPerBeat, beatsPerBar } = meterAt(tb, at);
        const said = op.bars[(bar - op.bar) % op.bars.length]!;
        const place = { from: at, to: barToTick(tb, bar + 1) };
        if (!('hits' in said)) instead.push(place);
        if ('same' in said) {
            const those = sameBar(tb, said.same, at, op.bar, last, notes, barOf);
            if (typeof those === 'string') return those;
            notes.push(...those);
        } else if ('hits' in said) {
            // The other drums of the bar go on.
            instead.push({ ...place, keys: new Set(said.hits.map(({ key }) => key)) });
            for (const { key, grid } of said.hits) {
                const step = (beatsPerBar * ticksPerBeat) / grid.length;
                for (const [i, hit] of [...grid].entries()) if (HITS[hit]) notes.push({ tick: at + Math.round(i * step), durTick: Math.max(1, Math.round(step)), pitch: key, vel: HITS[hit]! });
            }
        } else {
            const free = said.chords.filter(({ beats }) => beats === undefined).length;
            const share = Math.max(0, beatsPerBar - said.chords.reduce((sum, { beats = 0 }) => sum + beats, 0)) / (free || 1);
            let from = 0;
            const spans = said.chords.map(({ name, keys, beats = share, vel }) => {
                const known = keys ?? spelt.get(name!) ?? voiced(chordNamed(name!)!, near);
                if (keys && name) spelt.set(name, keys);
                if (known.length) near = known;
                return { keys: known, vel, from, to: (from += beats) };
            });
            if (from > beatsPerBar + 0.01 || (free && !share)) return `the chords of bar ${bar} are longer than its ${beatsPerBar} beats`;
            let beat = 0;
            const strokes = rhythm.length ? rhythm.map(({ keys, beats, vel }) => ({ keys, vel, from: beat, to: (beat += beats) })) : spans.map(({ from: one, to }) => ({ keys: [0], vel: PLAIN, from: one, to }));
            if (beat > beatsPerBar + 0.01) return `the rhythm is ${Math.round(beat * 100) / 100} beats long, and bar ${bar} has ${beatsPerBar}`;
            for (const { keys: struck, vel, from: one, to } of strokes) {
                const chord = struck.length ? spans.find((span) => one >= span.from - 0.01 && one < span.to - 0.01) : undefined;
                const [tick, end] = [at + Math.round(one * ticksPerBeat), at + Math.round(to * ticksPerBeat)];
                for (const pitch of chord?.keys ?? []) notes.push({ tick, durTick: Math.max(1, end - tick), pitch, vel: chord!.vel ?? vel });
            }
        }
    }
    return { notes, start: barToTick(tb, op.bar), end: barToTick(tb, last + 1), instead };
}

/** A chord as it is heard. */
interface Heard {
    tick: number;
    end: number;
    keys: readonly number[];
    vel: number;
}

/** Whole bars of chords over one rhythm, from `from` to `to`, as what a `chords` line says of them; null where they are none. */
export function printBars(tb: Timebase, chords: readonly Heard[], from: number, to: number, keyName: (key: number) => string, short: (value: number) => string): string | null {
    let rhythm: string | undefined;
    const bars: string[] = [];
    if (barStart(tb, from) !== from || chords.some(({ keys }) => keys.length < 3)) return null;
    for (let line = from; line < to; ) {
        const { ticksPerBar, ticksPerBeat } = meterAt(tb, line);
        const here = chords.filter(({ tick }) => tick >= line && tick < line + ticksPerBar);
        if (!here.length || here.at(-1)!.end > line + ticksPerBar) return null;
        const words: string[] = [];
        let at = line;
        for (const { tick, end, vel } of here) {
            if (tick > at) words.push(`-:${short((tick - at) / ticksPerBeat)}`);
            words.push(`${short((end - tick) / ticksPerBeat)}${vel === PLAIN ? '' : `!${vel}`}`);
            at = end;
        }
        if ((rhythm ??= words.join(' ')) !== words.join(' ')) return null;
        const said = here.map(({ keys }) => keys.map(keyName).join('+'));
        const names = said.filter((name, i) => name !== said[i - 1]);
        // Several share the bar evenly, and each stroke plays the one whose turn it is.
        if (here.some(({ tick }, i) => names[Math.floor(((tick - line) / ticksPerBar) * names.length + 0.001)] !== said[i])) return null;
        bars.push(names.join(' '));
        line += ticksPerBar;
    }
    return `${rhythm} | ${bars.join(' | ')}`;
}
