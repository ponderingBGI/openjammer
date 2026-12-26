/** What a step did, as one tells it: "Reverb: Mix 30% to 55%", "Deleted Echo". */

import { toPast } from '../a11y/historyPhrase';
import { displayName, formatParam } from '../components/params/paramModel';
import { kindParams, projectGraph, emptyOverlay } from '../core/projection';
import { parseConst, splitRef, type Kind } from '../core/protocol';
import { nodeName } from '../engine/registry';
import type { Recipe, Step } from './recipe';
import { levelOf, type State } from './state';

type Kinds = ReadonlyMap<string, Kind>;

/** A value of a card, as its row says it; null for one that is no number a person turns. */
function valueOf(state: State, kinds: Kinds, id: string, port: string): { name: string; says: string } | null {
    const node = state.patch.nodes.get(id);
    const kind = node && kinds.get(node.kind);
    const param = kind && kindParams(kind).find(({ name }) => name === port);
    if (!param || param.open) return null;
    const text = node.sets.get(port);
    const value = text === undefined ? { type: 'number', value: param.default } : parseConst(text);
    return value?.type === 'number' ? { name: displayName(param), says: formatParam(param, Number(value.value)) } : null;
}

/** The inputs a step turned, each once. */
const turned = (step: Step): string[] => [...new Set(step.lines.flatMap((line) => {
    const { level, kind, op } = levelOf(line);
    const ref = level === 'patch' && kind === null ? /^(?:set|unset) (\S+)/.exec(op)?.[1] : undefined;
    return ref ? [ref] : [];
}))];

const list = (names: readonly string[]) => {
    const all = [...new Set(names)];
    return all.length > 3 ? `${all.slice(0, 2).join(', ')} and ${all.length - 2} more` : all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all.at(-1)}` : (all[0] ?? '');
};

export interface Told {
    text: string;
    /** The cards and the parts of the song it was about, as far as they are there in the moment that shows it. */
    ids: string[];
    /** The moment that shows it: of what was deleted, the one before it went. */
    at: number;
}

/** The whole of it, for the one step that is looked at. */
export function tell(recipe: Recipe, step: Step, kinds: Kinds, ids: ReadonlySet<string>, version?: number): Told {
    const [before, after] = [recipe.before(step.id, version), recipe.after(step.id, version)];
    const cards = (state: State) => projectGraph({ kinds, patch: state.patch, layout: state.layout, song: state.song }, emptyOverlay()).nodes;
    const [was, is] = [cards(before), cards(after)];
    const here = [...ids];
    const gone = here.filter((id) => (was.has(id) && !is.has(id)) || (before.song.nodes.has(id) && !after.song.nodes.has(id)));
    const came = here.filter((id) => is.has(id) && !was.has(id));
    const names = (from: typeof was, of: readonly string[]) => of.flatMap((id) => (from.has(id) ? [nodeName(from.get(id)!)] : []));
    if (gone.length) {
        const at = recipe.previous(step.id, version);
        return { text: names(was, gone).length ? `Deleted ${list(names(was, gone))}` : toPast(step.says), ids: gone, at };
    }
    const told = { ids: here.filter((id) => is.has(id) || after.song.nodes.has(id)), at: step.id };
    if (names(is, came).length) return { ids: came, at: step.id, text: `Added ${list(names(is, came))}` };
    const values = turned(step).flatMap((ref) => {
        const [id, port] = splitRef(ref);
        const [from, to] = [valueOf(before, kinds, id, port), valueOf(after, kinds, id, port)];
        return is.has(id) && to && from?.says !== to.says ? [{ id, card: nodeName(is.get(id)!), ...to, from: from?.says }] : [];
    });
    const [first] = values;
    if (first) told.ids = [...new Set(values.map(({ id }) => id))];
    if (first && values.length === 1) return { ...told, text: `${first.card}: ${first.name} ${first.from === undefined ? '' : `${first.from} → `}${first.says}` };
    if (first) return { ...told, text: `Changed ${list(values.map(({ card }) => card))}` };
    const says = toPast(step.says);
    return { ...told, text: says === 'Edited patch' ? 'Changed from outside' : says };
}

/** What a step did to the card `id`, in a word or two; null where it is not about it. `kind` is the card's. */
export function toldOf(step: Step, id: string, kind: string, kinds: Kinds): string | null {
    let says: string | null = null;
    for (const line of step.lines) {
        const { level, kind: within, op } = levelOf(line);
        if (within === kind && kinds.get(kind)?.patch) says ??= 'Changed inside';
        if (level !== 'patch' || within !== null) continue;
        if (op.startsWith(`node ${id} `)) return 'Added';
        if (op === `del ${id}`) return 'Deleted';
        const [, verb, ref = '', value] = /^(set|unset) (\S+)(?: (.+))?$/.exec(op) ?? [];
        if (verb && splitRef(ref)[0] === id) {
            const [, port] = splitRef(ref);
            const spec = kinds.get(kind);
            const param = spec && kindParams(spec).find(({ name }) => name === port);
            const is = value === undefined ? null : parseConst(value);
            if (param && !param.open && (is === null || is.type === 'number')) says = `${displayName(param)} ${formatParam(param, is ? Number(is.value) : param.default)}`;
            else says ??= 'Changed';
        }
        const wire = /^wire (\S+) -> (\S+)$/.exec(op);
        if (wire && [wire[1]!, wire[2]!].some((end) => splitRef(end)[0] === id)) says ??= 'Connected';
        const off = /^unwire (\S+)$/.exec(op);
        if (off && splitRef(off[1]!)[0] === id) says ??= 'Unplugged';
    }
    return says;
}
