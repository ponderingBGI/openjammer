/**
 * The versions a browser kept of a project before there were steps
 * (`versions.json`), as steps: the oldest is what the project began as, and
 * each one after it a step from the one before, under the name it had. Asked
 * once, when a project with versions and no steps is opened.
 */

import { docFromLines } from '../core/protocol';
import { emptyInside, emptyState, differs, insideLines, linesOf, take, type State } from './state';
import { writeNotes, type Note } from './recipe';

interface Version {
    time: number;
    summary: string;
    name?: string;
    patch: string;
    layout: string;
    song: string;
    own: string;
}

function readVersions(text: string): Version[] {
    try {
        const kept = JSON.parse(text) as { versions?: unknown };
        const list = Array.isArray(kept) ? kept : kept.versions;
        if (!Array.isArray(list)) return [];
        return (list as unknown[]).flatMap((kept) => {
            if (typeof kept !== 'object' || kept === null) return [];
            const one = kept as Record<string, unknown>;
            const word = (key: string) => (typeof one[key] === 'string' ? (one[key] as string) : '');
            if (typeof one.time !== 'number' || typeof one.patch !== 'string') return [];
            return [{ time: one.time, summary: word('summary') || 'Edited', ...(word('name') ? { name: word('name') } : {}), patch: one.patch, layout: word('layout'), song: word('song'), own: word('own') }];
        }).sort((a, b) => a.time - b.time);
    } catch {
        return [];
    }
}

const linesIn = (text: string) => text.split('\n').filter((line) => line.trim() !== '');

function stateOf(version: Version): State {
    const state = { ...emptyState(), patch: docFromLines(linesIn(version.patch)), layout: docFromLines(linesIn(version.layout)), song: docFromLines(linesIn(version.song)) };
    for (const line of linesIn(version.own)) {
        const [, kind, change] = /^(?:own )?(\S+)(?: (.*))?$/.exec(line) ?? [];
        if (!kind) continue;
        if (!state.insides.has(kind)) state.insides.set(kind, emptyInside());
        if (change) take(state, `inside ${kind} ${change}`);
    }
    return state;
}

/** The kept versions as lines of the steps' file; none for a project without. */
export function stepsFromVersions(text: string): string[] {
    const notes: Note[] = [];
    let was = null as State | null;
    let id = 0;
    for (const version of readVersions(text)) {
        let state: State;
        try {
            state = stateOf(version);
        } catch {
            // One that cannot be read leaves the others as they are.
            continue;
        }
        if (!was) notes.push({ k: 'base', t: version.time, lines: linesOf({ ...state, insides: new Map() }) });
        const known = was?.insides;
        for (const [kind, inside] of state.insides) if (!known?.has(kind)) notes.push({ k: 'kind', kind, lines: insideLines(kind, inside) });
        const lines: string[] = was ? differs(was, state) : [];
        // One that is as the one before it stays if it has a name: a person made it so.
        if (lines.length || (was && version.name)) notes.push({ k: 'step', id: ++id, t: version.time, says: version.summary, lines });
        if (version.name) notes.push({ k: 'name', id, name: version.name });
        // A group a version does not know stays among the kinds.
        const insides: State['insides'] = new Map([...(known ?? []), ...state.insides]);
        was = { ...state, insides };
    }
    return writeNotes(notes, 1);
}
