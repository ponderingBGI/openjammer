/**
 * Bring a project up in the engine of a page: the kinds are known already;
 * this gives the engine a peer name, so every edit it takes is stamped, and
 * then either the project's log (merged, never loaded, so the stamps stay
 * the project's) or, for a new project, its starting patch; the project's own
 * kinds (its groups) before the nodes of them; and the song
 * beside the patch, from the ops the log keeps of it or the one it starts
 * with.
 *
 * Pure: the AudioWorklet runs it, and so do the tests, on the same engine.
 */

import { songOpGroups, songOpsRequest } from '../protocol';
import type { Engine } from './webDoor';
import { stampsOf, type Stamped } from './webLog';

/** What a project starts from. */
export interface ProjectStart {
    /** A new project: the patch it starts with (empty for an empty one). */
    patch?: string;
    /** The groups it has already, as `own` lines without the word: known before the patch. */
    own?: string;
    /** And its layout. */
    layout?: string;
    /**
     * A patch made from an old project: taken op by op when it does not load
     * whole, leaving out (and saying) what the engine refuses.
     */
    lenient?: boolean;
    /** A new project: the requests that make its groups, asked for once its patch and layout are in. */
    groups?: string[];
    /** A kept project: its log, as `readLog` read it. */
    log?: Stamped;
    /** A new project: the song it starts with, as a song file holds it. */
    song?: string;
}

interface Booted {
    /** What the engine stamped while starting: a new project's first lines, to keep. */
    stamped: Stamped;
    /** What could not be taken back from the log, or why the patch does not run. */
    problems: string[];
    /** Whether the patch runs now. One that does not compile runs once an edit mends it. */
    running: boolean;
}

const ok = (answer: string) => answer.endsWith('\nok') || answer === 'ok';
const whys = (answer: string) => answer.split('\n').filter((l) => l.startsWith('why ')).map((l) => l.slice(4));

/**
 * Merge stamped lines into one side, all at once; when the engine refuses the
 * whole (a line it cannot read), one by one, leaving out those it refuses.
 */
function mergeSide(engine: Engine, layout: boolean, lines: readonly string[], problems: string[]): void {
    if (!lines.length) return;
    const head = layout ? 'layout merge' : 'merge';
    if (ok(engine.say(`${head}\n${lines.join('\n')}`))) return;
    let dropped = 0;
    for (const line of lines) if (!ok(engine.say(`${head}\n${line}`))) dropped++;
    if (dropped) problems.push(`${dropped} kept edit${dropped === 1 ? '' : 's'} of the ${layout ? 'layout' : 'patch'} could not be read`);
}

/** Load a side whole; when it is refused and `lenient`, op by op, leaving out what is refused. */
function loadSide(engine: Engine, layout: boolean, text: string, lenient: boolean, problems: string[]): void {
    const head = layout ? 'layout load' : 'load';
    const loaded = engine.say(`${head}\n${text}`);
    if (ok(loaded)) return;
    if (!lenient) throw new Error(`the patch does not load: ${whys(loaded).join('; ')}`);
    let dropped = 0;
    for (const line of text.split('\n')) {
        if (!line.trim() || line.trim().startsWith('#')) continue;
        if (!ok(engine.say(layout ? `layout ${line}` : line))) dropped++;
    }
    if (dropped) problems.push(`${dropped} line${dropped === 1 ? '' : 's'} of the ${layout ? 'layout' : 'patch'} could not be taken`);
}

/** The lines of an answer that start with `word `, with it taken off. */
const said = (answer: string, word: string) =>
    answer
        .split('\n')
        .filter((l) => l.startsWith(`${word} `))
        .map((l) => l.slice(word.length + 1));

/**
 * Load the song: whole, or, when the engine cannot read it whole (an op that
 * no longer applies), in `song ops` requests of many, and a request it
 * refuses op by op, leaving out those it refuses. The ops it says it took
 * are returned, to keep.
 */
function loadSong(engine: Engine, ops: readonly string[], problems: string[]): string[] {
    if (!ops.length) return [];
    const whole = engine.say(`song load\n${ops.join('\n')}`);
    if (ok(whole)) {
        problems.push(...said(whole, 'problem').map((p) => `the song: ${p}`));
        return said(whole, 'song');
    }
    let dropped = 0;
    const taken: string[] = [];
    const real = ops.map((op) => op.trim()).filter((op) => op && !op.startsWith('#'));
    for (const group of songOpGroups(real)) {
        if (group.length > 1 && ok(engine.say(songOpsRequest(group)))) {
            taken.push(...group);
            continue;
        }
        for (const op of group) {
            if (ok(engine.say(`song ${op}`))) taken.push(op);
            else dropped++;
        }
    }
    if (dropped) problems.push(`${dropped} kept edit${dropped === 1 ? '' : 's'} of the song could not be read`);
    return taken;
}

/**
 * Start a project in an engine that knows its kinds. `peer` names this page's
 * edits (letters, digits, `.`, `_`, `-`); `rate` is the page's sample rate.
 * It runs the sound alone: the pictures have an engine of their own (`pictureLink.ts`).
 */
export function bootProject(engine: Engine, start: ProjectStart, peer: string, rate: number): Booted {
    const problems: string[] = [];
    let stamped: Stamped = { patch: [], layout: [] };
    if (start.log) {
        const named = engine.say(`peer ${peer}`);
        if (!ok(named)) throw new Error(whys(named).join('; ') || 'the engine took no peer name');
        if (start.log.own?.length) {
            const kinds = engine.say(`own load\n${start.log.own.join('\n')}`);
            problems.push(...said(kinds, 'problem'), ...whys(kinds));
        }
        mergeSide(engine, false, start.log.patch, problems);
        mergeSide(engine, true, start.log.layout, problems);
        // The log holds the song already: nothing of it is kept again.
        loadSong(engine, start.log.song ?? [], problems);
    } else {
        const own = start.own ? engine.say(`own load\n${start.own}`) : '';
        problems.push(...said(own, 'problem'), ...(own ? whys(own) : []));
        if (start.patch) loadSide(engine, false, start.patch, !!start.lenient, problems);
        if (start.layout) loadSide(engine, true, start.layout, true, problems);
        // What is loaded becomes this peer's work: the new project's first lines.
        const named = engine.say(`peer ${peer}`);
        if (!ok(named)) throw new Error(whys(named).join('; ') || 'the engine took no peer name');
        const lines = [...own.split('\n'), ...named.split('\n')];
        for (const request of start.groups ?? []) {
            const made = engine.say(request);
            if (ok(made)) lines.push(...made.split('\n'));
            // What it would have grouped stays as it is.
            else problems.push(`a group could not come as it was ('${request}'): ${whys(made).join('; ')}`);
        }
        stamped = stampsOf(lines);
        // The song it starts with is its first ops of the song.
        const song = loadSong(engine, (start.song ?? '').split('\n'), problems);
        if (song.length) stamped.song = song;
    }
    const started = engine.say(`run ${rate} sound`);
    const running = ok(started);
    if (!running) problems.push(`the patch does not run: ${whys(started).join('; ')}`);
    return { stamped, problems, running };
}
