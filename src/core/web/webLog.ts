/**
 * A project's log in the page: the stamped lines the engine says for each
 * edit it takes, one a line, `p ` before an edit of the patch and `l ` before
 * one of the layout. Appended to, never rewritten, and read back with the
 * engine's `merge` (`webBoot.ts`). The song beside the patch is kept in the
 * same log, as the ops a song file holds, `s ` before each: they are not
 * stamped, and are read back in order, as `oj` reads a song file. The kinds
 * of the project (its groups) are kept there too, `k ` before each `own` line
 * the engine said: in order and not stamped either.
 *
 * An edit that changes a kind stands between a line `b` and a line `e`, and
 * is read whole or not at all: a kind half replaced, or replaced without the
 * wires to its new ports, is a project that never was.
 *
 * A write cut short may leave a last line with no end, or a `b` with no `e`:
 * neither is read (`wholeLog`). A line of none of these is not read either. What is read is a prefix
 * of what was written, in order, so a merge of it is the project as it was
 * at some edit.
 */

/** What the engine said it stamped, by side. */
export interface Stamped {
    patch: string[];
    layout: string[];
    /** Ops of the song, in order: not stamped. */
    song?: string[];
    /** Changes of the project's own kinds, in order, as the engine's `own` lines say them: not stamped. */
    own?: string[];
}

/** What an answer says to keep: `stamped <line>` for the patch, `layout stamped <line>` for the layout, `own <line>` for a kind of the project. */
export function stampsOf(lines: readonly string[]): Stamped {
    const patch: string[] = [];
    const layout: string[] = [];
    const own: string[] = [];
    for (const line of lines) {
        if (line.startsWith('stamped ')) patch.push(line.slice('stamped '.length));
        else if (line.startsWith('layout stamped ')) layout.push(line.slice('layout stamped '.length));
        else if (line.startsWith('own ')) own.push(line.slice('own '.length));
    }
    return own.length ? { patch, layout, own } : { patch, layout };
}

/**
 * The text to append for some stamped lines: whole lines, each ending in a
 * newline. A kind goes before the nodes of it, and an edit that changes one
 * is marked as one, so a write cut short leaves none of it.
 */
export function logText(stamped: Stamped): string {
    const clean = (line: string) => !line.includes('\n') && !line.includes('\r');
    const own = (stamped.own ?? []).filter(clean).map((l) => `k ${l}\n`);
    return [
        ...(own.length ? ['b\n'] : []),
        ...own,
        ...stamped.patch.filter(clean).map((l) => `p ${l}\n`),
        ...stamped.layout.filter(clean).map((l) => `l ${l}\n`),
        ...(stamped.song ?? []).filter(clean).map((l) => `s ${l}\n`),
        ...(own.length ? ['e\n'] : []),
    ].join('');
}

/** A log without what a write cut short left at its end: half a line, or an edit that was begun and not ended. */
export function wholeLog(text: string): string {
    const lines = text.slice(0, text.lastIndexOf('\n') + 1);
    const from = `\n${lines}`;
    const begun = from.indexOf('\nb\n', Math.max(0, from.lastIndexOf('\ne\n')));
    return begun < 0 ? lines : lines.slice(0, begun);
}

/** Read a log: every whole line of each side, of the song and of the project's kinds, in order. */
export function readLog(text: string): Stamped {
    const patch: string[] = [];
    const layout: string[] = [];
    const song: string[] = [];
    const own: string[] = [];
    const sides = [patch, layout, song, own];
    // How much of each side there was when the edit being read began.
    let begun: number[] | null = null;
    for (const line of wholeLog(text).split('\n')) {
        if (line.startsWith('p ')) patch.push(line.slice(2));
        else if (line.startsWith('l ')) layout.push(line.slice(2));
        else if (line.startsWith('s ')) song.push(line.slice(2));
        else if (line.startsWith('k ')) own.push(line.slice(2));
        else if (line === 'e') begun = null;
        else if (line === 'b') {
            // One begun before it and never ended was cut short, and written again from here.
            begun?.forEach((length, at) => (sides[at]!.length = length));
            begun = sides.map((side) => side.length);
        }
    }
    return { patch, layout, ...(song.length ? { song } : {}), ...(own.length ? { own } : {}) };
}

/**
 * The `own` lines of the project's groups as patch lines that name blobs: a
 * node inside a group is `<kind>/<id>`. `namedBlobs` then finds what a
 * group names inside as it finds what the patch names.
 */
export function insidesText(own: string): string {
    return own
        .split('\n')
        .map((line) => {
            const [kind, word, id, ...rest] = line.split(' ');
            if (word === 'node' || word === 'set') return `${word} ${kind}/${id} ${rest.join(' ')}\n`;
            return '';
        })
        .join('');
}
