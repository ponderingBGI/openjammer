/** What the words mean where nothing, or little, is called so: "like in a cave" is a reverb (`ai/meaning`). */

import { useEffect, useState } from 'react';
import { meant } from '../../ai/meaning/meaning';
import type { Thing } from '../../ai/meaning/words';
import { kindActionId } from '../../core/kindActions';
import { wantsFor } from '../../core/wants';
import { queryActions, type Action, type ActionCtx } from '../../store/commandRegistry';
import { fittingCommands, isNamed, nameOf, saysSomething, scopeOf, type Fitting } from './commands';
import { placeIn } from './narrower';

/** With fewer letters anything is meant. */
const FROM = 3;
/** So long the keys rest before it is asked: what is found by name does not wait. In milliseconds. */
const RESTS_MS = 180;
/** So many with what is found by name, and at least so many of its own. */
const [ALL, OWN] = [6, 2];

/** All the ways a thing is said: its names, what is said of it, and what people want when they mean it. */
const saysOf = (action: Action): string[] => [
    nameOf(action), ...(action.aka ?? []), ...(action.kind && action.id !== kindActionId(action.kind) ? [] : wantsFor(action.kind ?? '')),
    ...(action.setting?.about ? [action.setting.about] : []), ...(action.keywords ?? []).filter(saysSomething),
];

/** Reuse the same `Thing[]` reference while the visible action list has not changed, so the worker does not re-index on every keystroke. */
let cachedActions: readonly Action[] = [];
let cachedThings: readonly Thing[] = [];

function thingsFor(visible: readonly Action[]): readonly Thing[] {
    if (visible.length === cachedActions.length && visible.every((action, i) => action === cachedActions[i])) {
        return cachedThings;
    }
    cachedActions = visible;
    cachedThings = visible.map((action): Thing => ({ id: action.id, says: saysOf(action) }));
    return cachedThings;
}

export async function relatedTo(text: string, ctx: ActionCtx): Promise<Fitting[]> {
    const scoped = scopeOf(text, ctx);
    const words = (scoped ? scoped.rest : text).trim();
    if (words.length < FROM || scoped?.path[0]!.id === 'sounds') return [];
    const shown = scoped ? [] : fittingCommands(text, ctx);
    if (shown.some(({ action, level }) => level !== undefined || isNamed(text, action))) return [];
    const within = scoped?.path.at(-1)!.place;
    const actions = new Map(queryActions(ctx, { surface: 'palette' })
        .filter((action) => !action.disabledReason && !action.away && (within === undefined || placeIn(action).startsWith(within)))
        .map((action) => [action.id, action]));
    const things = thingsFor([...actions.values()]);
    const known = new Set(shown.map(({ action }) => action.id));
    return (await meant(words, things)).filter(({ id }) => !known.has(id)).slice(0, Math.max(OWN, ALL - shown.length)).map(({ id }) => ({ action: actions.get(id)!, named: false }));
}

/** The same while somebody types. What was meant before stays until there is an answer, so that nothing jumps. */
export function useRelated(text: string, ctx: ActionCtx, asks: boolean): Fitting[] {
    const [found, setFound] = useState<{ text: string; things: Fitting[] }>({ text: '', things: [] });
    useEffect(() => {
        if (!asks || text.trim().length < FROM) return;
        let on = true;
        const rests = setTimeout(() => void relatedTo(text, ctx).then((things) => { if (on) setFound({ text, things }); }), RESTS_MS);
        return () => { on = false; clearTimeout(rests); };
    }, [text, ctx, asks]);
    return asks && found.text && text.startsWith(found.text) ? found.things : NONE;
}
const NONE: Fitting[] = [];
