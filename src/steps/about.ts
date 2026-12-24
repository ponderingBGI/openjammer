/**
 * What a step is about, read from its lines: which picture stands for it on
 * the line of steps, which cards and clips it touched, and what it is called
 * where nobody named it.
 */

import { splitRef } from '../core/protocol';
import { levelOf } from './state';

/** The picture of a step. `move` only moved cards about, and is drawn small. */
export type StepKind = 'add' | 'delete' | 'swap' | 'cable' | 'turn' | 'move' | 'notes' | 'clip' | 'song';

export interface About {
    kind: StepKind;
    /** The cards, tracks and clips it touched, by their ids; a card by its kind where it is a group (`kind:group.1`). */
    ids: ReadonlySet<string>;
}

const MADE = /^(node|del|kind) (\S+)(?: (\S+))?/;
const VALUE = /^(set|unset|move) (\S+)/;
const WIRE = /^(?:wire (\S+) -> (\S+)|unwire (\S+))$/;

export function aboutOf(lines: readonly string[]): About {
    const ids = new Set<string>();
    const did = { made: 0, gone: 0, wired: 0, turned: 0, moved: 0 };
    const song = { notes: 0, clips: 0, other: 0 };
    const notes = new Set<string>();
    for (const line of lines) {
        const { level, kind, op } = levelOf(line);
        if (kind !== null) ids.add(`kind:${kind}`);
        const [, verb, id, of] = MADE.exec(op) ?? [];
        const ref = VALUE.exec(op)?.[2];
        const wire = WIRE.exec(op);
        const touched = id ? [id] : ref ? [splitRef(ref)[0]] : wire ? [wire[1], wire[2], wire[3]].flatMap((end) => (end ? [splitRef(end)[0]] : [])) : [];
        if (kind === null) for (const one of touched) ids.add(one);
        if (level === 'song') {
            if (of === 'note') notes.add(id!);
            if (of === 'note' || /\.(key|vel)$/.test(ref ?? '') || notes.has(touched[0] ?? '')) song.notes++;
            else if (of === 'clip' || /\.(at|len|offset)$/.test(ref ?? '')) song.clips++;
            else if (of !== 'midi') song.other++;
        } else if (level === 'layout') did.moved++;
        else if (verb === 'node') did.made++;
        else if (verb === 'del') did.gone++;
        else if (verb === 'kind') { did.made++; did.gone++; }
        else if (wire) did.wired++;
        else did.turned++;
    }
    const kind: StepKind =
        did.made && did.gone ? 'swap'
        : did.made ? 'add'
        : did.gone ? 'delete'
        : did.wired ? 'cable'
        : did.turned ? 'turn'
        : song.clips ? 'clip'
        : song.notes ? 'notes'
        : song.other || lines.some((line) => levelOf(line).level === 'song') ? 'song'
        : 'move';
    return { kind, ids };
}

const some = (n: number, one: string) => (n === 1 ? one : `${n} ${one}s`);

/** What a step that changed only the song did, in the words of a menu; null when it did more. */
export function songWords(lines: readonly string[]): string | null {
    const ops = lines.map(levelOf);
    if (!ops.length || ops.some(({ level }) => level !== 'song')) return null;
    const made = (kind: string) => ops.filter(({ op }) => new RegExp(`^node \\S+ ${kind}( |$)`).test(op)).length;
    const [tracks, clips, notes] = [made('track'), made('clip'), made('note')];
    if (tracks) return `Add ${some(tracks, 'track')}`;
    if (clips) return `Add ${some(clips, 'clip')}`;
    if (notes) return `Add ${some(notes, 'note')}`;
    if (ops.every(({ op }) => op.startsWith('del '))) return 'Delete from the song';
    return 'Edit song';
}
