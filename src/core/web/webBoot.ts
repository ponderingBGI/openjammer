/**
 * Bring a project up in the engine of a page: the kinds are known already;
 * this gives the engine a peer name, so every edit it takes is stamped, and
 * then either the project's log (merged, never loaded, so the stamps stay
 * the project's) or, for a new project, its starting patch.
 *
 * Pure: the AudioWorklet runs it, and so do the tests, on the same engine.
 */

import type { Engine } from './webDoor';
import { stampsOf, type Stamped } from './webLog';

/** What a project starts from. */
export interface ProjectStart {
    /** A new project: the patch it starts with (empty for an empty one). */
    patch?: string;
    /** A kept project: its log, as `readLog` read it. */
    log?: Stamped;
}

export interface Booted {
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

/**
 * Start a project in an engine that knows its kinds. `peer` names this page's
 * edits (letters, digits, `.`, `_`, `-`); `rate` is the page's sample rate.
 */
export function bootProject(engine: Engine, start: ProjectStart, peer: string, rate: number): Booted {
    const problems: string[] = [];
    let stamped: Stamped = { patch: [], layout: [] };
    if (start.log) {
        const named = engine.say(`peer ${peer}`);
        if (!ok(named)) throw new Error(whys(named).join('; ') || 'the engine took no peer name');
        mergeSide(engine, false, start.log.patch, problems);
        mergeSide(engine, true, start.log.layout, problems);
    } else {
        if (start.patch) {
            const loaded = engine.say(`load\n${start.patch}`);
            if (!ok(loaded)) throw new Error(`the patch does not load: ${whys(loaded).join('; ')}`);
        }
        // What is loaded becomes this peer's work: the new project's first lines.
        const named = engine.say(`peer ${peer}`);
        if (!ok(named)) throw new Error(whys(named).join('; ') || 'the engine took no peer name');
        stamped = stampsOf(named.split('\n'));
    }
    const started = engine.say(`run ${rate}`);
    const running = ok(started);
    if (!running) problems.push(`the patch does not run: ${whys(started).join('; ')}`);
    return { stamped, problems, running };
}
