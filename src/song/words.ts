/**
 * The words of a song as `text.lyrics` holds them, read for a page that shows
 * all of them: a line of the text each, with the beats it starts on. The rules
 * are the kind's own (`core/kinds/text.lyrics/kind.rs`). And the other way:
 * the words again, with a line's start written in front of it. Pure.
 */

/** How the kind counts: beats in a bar, beats in a minute, and the bars a line stays when it says nothing. */
export interface WordsTime {
    perBar: number;
    bpm: number;
    bars: number;
}

export interface WordLine {
    /** Which line of the text it is, from 0. */
    row: number;
    /** What is sung, or what a note says. Empty: a pause. */
    words: string;
    /** What stands above the words, and before which letter: `[G]`, `[quietly]`. */
    above: { at: number; says: string }[];
    /** `[Chorus]`, `[capo 2]`: for whoever reads, not sung. */
    note: boolean;
    /** Whether it says itself when it starts. */
    marked: boolean;
    /** The beats it starts on, from the start of the song: more than one for words that come again. */
    starts: number[];
}

/** What a lyrics file says about itself, which nobody on a stage wants to read. */
const ABOUT_THE_FILE = /^(ar|al|ti|au|lr|by|re|ve|tool|length|offset|la|#)\s*:/i;

const number = (text: string) => (/^[\d.]+$/.test(text) ? Number(text) : NaN);

/** The beat a mark means, or `null` when it is none: `5`, `5.3`, `1:12.5`. */
function beatOf(mark: string, { perBar, bpm }: WordsTime): number | null {
    const colon = mark.indexOf(':');
    const dot = mark.indexOf('.');
    const beat = colon >= 0
        ? ((number(mark.slice(0, colon)) * 60 + number(mark.slice(colon + 1))) * bpm) / 60
        : (number(dot < 0 ? mark : mark.slice(0, dot)) - 1) * perBar + number(dot < 0 ? '1' : mark.slice(dot + 1)) - 1;
    return Number.isFinite(beat) ? beat : null;
}

/** The brackets a line starts with, and what comes after them. */
function apart(line: string): { inside: string[]; words: string } {
    const inside: string[] = [];
    let words = line.trim();
    for (let end = words.indexOf(']'); words.startsWith('[') && end > 0; end = words.indexOf(']')) {
        inside.push(words.slice(1, end).trim());
        words = words.slice(end + 1).trimStart();
    }
    return { inside, words };
}

/** The words of a line, and what stands above them. */
function sungOf(line: string, before: string[]): Pick<WordLine, 'words' | 'above'> {
    const above = before.map((says) => ({ at: 0, says }));
    let words = '';
    let end = 0;
    for (const mark of line.matchAll(/\[([^\]]*)\]/g)) {
        words += line.slice(end, mark.index);
        end = mark.index + mark[0].length;
        if (mark[1]!.trim()) above.push({ at: words.length, says: mark[1]!.trim() });
    }
    return { words: words + line.slice(end), above };
}

const linesOf = (text: string) => text.trimEnd().split('\n');

export function readWords(text: string, time: WordsTime): WordLine[] {
    let next = 0;
    return linesOf(text).flatMap((line, row): WordLine[] => {
        const { inside, words } = apart(line);
        const said = inside.filter((mark) => beatOf(mark, time) === null);
        if (!words && said.length) {
            const about = said.filter((note) => !ABOUT_THE_FILE.test(note)).join(' · ');
            return about ? [{ row, words: about, above: [], note: true, marked: false, starts: [] }] : [];
        }
        const marks = inside.flatMap((mark) => beatOf(mark, time) ?? []);
        const starts = marks.length ? marks : [next];
        next = starts.at(-1)! + time.bars * time.perBar;
        return [{ row, ...sungOf(words, said), note: false, marked: marks.length > 0, starts }];
    });
}

/** Whether somebody sings it: no note, no pause. */
export const isSung = (line: WordLine): boolean => !line.note && line.words !== '';

/** The mark of a beat: `[5]` for a bar, `[5.3]` for its third beat. */
function markOf(beat: number, perBar: number): string {
    const bar = Math.floor(beat / perBar);
    const rest = beat - bar * perBar;
    return `[${bar + 1}${rest ? `.${rest + 1}` : ''}]`;
}

/** A line that starts on this beat and on no other. */
function marked(line: string, beat: number, time: WordsTime): string {
    // What else stands before the words stays as it is written.
    const kept = line.trim().replace(/^(?:\[[^\]]*\]\s*)+/, (marks) => marks.replace(/\[([^\]]*)\]\s*/g, (whole, mark: string) => (beatOf(mark.trim(), time) === null ? whole : '')));
    return `${markOf(beat, time.perBar)} ${kept}`.trimEnd();
}

/**
 * Words that come again, each time on a line of their own, all in the order
 * they are sung: so that every one of them can be given its time. The same
 * text where nothing comes again.
 */
export function writtenOut(text: string, time: WordsTime): string {
    const read = readWords(text, time);
    if (!read.some(({ starts }) => starts.length > 1)) return text;
    const lines = linesOf(text);
    // A note stands before the words that follow it, and goes with them.
    let above: string[] = [];
    const placed = read.flatMap((line) => {
        if (line.note) {
            above.push(lines[line.row]!);
            return [];
        }
        const notes = above;
        above = [];
        return line.starts.map((at, time_) => ({ at, lines: [...(time_ ? [] : notes), marked(lines[line.row]!, at, time)] }));
    });
    return [...placed.sort((a, b) => a.at - b.at).flatMap((one) => one.lines), ...above].join('\n');
}

/** The line to give a time next while the song is at this beat: the first after those that have one already. */
export function nextToTime(text: string, beat: number, time: WordsTime): number | null {
    const sung = readWords(text, time).filter(isSung);
    const past = sung.filter((line) => line.marked && line.starts.some((at) => at < beat)).at(-1);
    return sung[past ? sung.indexOf(past) + 1 : 0]?.row ?? null;
}

/** A hand comes a little after what it hears, by this many seconds. */
const LATE = 0.12;

/** The beat of the song a tap means. */
export const tappedBeat = (position: number, bpm: number): number => Math.max(0, Math.round(position - (LATE * bpm) / 60));

/**
 * The words with this line starting on this beat. A pause before it that says
 * nothing about its time ends the line before after its bars, but never the
 * line that starts here.
 */
export function startsAt(text: string, row: number, beat: number, time: WordsTime): string {
    const lines = linesOf(text);
    const read = readWords(text, time);
    const before = read.filter((line) => isSung(line) && line.row < row).at(-1);
    const runsOut = before ? before.starts.at(-1)! + time.bars * time.perBar : 0;
    for (const line of read) {
        if (!line.note && line.words === '' && line.row < row && line.row > (before?.row ?? -1)) {
            lines[line.row] = runsOut < beat ? '' : markOf(beat, time.perBar);
        }
    }
    lines[row] = marked(lines[row]!, beat, time);
    return lines.join('\n');
}

/** The sung line one on from this beat, or one back, and where it starts. */
export function lineFrom(text: string, beat: number, by: 1 | -1, time: WordsTime): { row: number; at: number } | null {
    const all = readWords(text, time).filter(isSung).flatMap(({ row, starts }) => starts.map((at) => ({ row, at }))).sort((a, b) => a.at - b.at);
    // The line it stands on is neither one on nor one back.
    return (by > 0 ? all.find(({ at }) => at > beat + 0.02) : all.filter(({ at }) => at < beat - 0.02).at(-1)) ?? null;
}

/** `G`, `C#m7`, `Bb/D`; and what stands between chords on a line of them. */
const CHORD = /^\(?[A-H][#b♯♭]?(?:maj|min|dim|aug|sus|add|m|M|\+|°|ø|-|[#b]?\d+|\(|\)|,)*(?:\/[A-H][#b♯♭]?)?\)?$/;
const BETWEEN = /^(?:\||\|\||-|%|N\.?C\.?|x\d+)$/;

const chordsOn = (line: string): { at: number; says: string }[] | null => {
    const parts = [...line.matchAll(/\S+/g)].map((part) => ({ at: part.index, says: part[0] }));
    const chords = parts.filter(({ says }) => CHORD.test(says));
    return chords.length && parts.every(({ says }) => CHORD.test(says) || BETWEEN.test(says)) ? chords : null;
};

/** The parts of a ChordPro file that have a name here. */
const PARTS: Readonly<Record<string, string>> = { soc: 'Chorus', start_of_chorus: 'Chorus', chorus: 'Chorus', sov: 'Verse', start_of_verse: 'Verse', sob: 'Bridge', start_of_bridge: 'Bridge' };

/** What a line in braces is in a ChordPro file: a note, or nothing anybody sings from. */
function directive(line: string): string | null | undefined {
    const [, name, about] = /^\{\s*([\w-]+)\s*(?::\s*(.*?))?\s*\}$/.exec(line.trim()) ?? [];
    if (!name) return undefined;
    const said = /^(c|comment|ci|comment_italic|cb|comment_box)$/.test(name) ? about : PARTS[name] && (about || PARTS[name]);
    return said ? `[${said}]` : null;
}

/**
 * Words as they are found: with the chords on a line of their own above them,
 * or as a ChordPro file. Each chord goes into the words, before the letter it
 * stands over. A text with none of that stays as it is.
 */
export function withChordsIn(text: string): string {
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    const out: string[] = [];
    for (let row = 0; row < lines.length; row++) {
        const line = lines[row]!;
        const said = directive(line);
        if (said !== undefined) {
            if (said) out.push(said);
            continue;
        }
        const chords = chordsOn(line);
        if (!chords) {
            out.push(line);
            continue;
        }
        const sung = lines[row + 1] ?? '';
        if (!sung.trim() || chordsOn(sung) || /^\s*[[{]/.test(sung)) {
            // Nobody sings: they are for whoever plays.
            out.push(`[${line.trim().split(/\s+/).join(' ')}]`);
            continue;
        }
        row++;
        const end = sung.trimEnd().length;
        const over = chords.filter(({ at }) => at < end).reduceRight((words, { at, says }) => `${words.slice(0, at)}[${says}]${words.slice(at)}`, sung.trimEnd());
        out.push([over, ...chords.filter(({ at }) => at >= end).map(({ says }) => `[${says}]`)].join(' '));
    }
    return out.join('\n');
}
