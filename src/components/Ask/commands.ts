/**
 * The commands that fit what is being typed, best first: how well the words
 * fit, and what the person picks most. A plain name ("reverb", "undo") is a
 * command; a sentence is an ask.
 */

import { kindActionId } from '../../core/kindActions';
import { instrumentActionId } from '../../core/kindWords';
import { PASTE } from '../Canvas/canvasVerbs';
import { queryActions, type Action, type ActionCtx } from '../../store/commandRegistry';
import { usePaletteLearningStore } from '../../store/paletteLearningStore';
import { score } from '../../store/paletteScore';
import { tempoSaid } from './songCommands';

/** How many are shown at once. */
const MOST = 5;

/**
 * What can be pulled off the shelf, four to a row: what is played, what else
 * sounds and where it goes, and what is done to it. Always at the same places,
 * so the hand learns them, and also while the add-on it comes with is not on:
 * picking it brings that.
 */
const SHELF = [
    ...['keys.in', 'audio.poly'].map(kindActionId), instrumentActionId(1), kindActionId('audio.drums'),
    ...['audio.sampler', 'audio.in', 'audio.looper', 'audio.out'].map(kindActionId),
    ...['audio.filter', 'audio.distortion', 'audio.delay', 'audio.reverb'].map(kindActionId),
];

/** How many that would be fetched first are shown with them, from how many letters on. */
const MOST_AWAY = 3;
const AWAY_FROM = 3;

export interface Fitting {
    action: Action;
    /** The words name it: Enter runs it rather than asking. */
    named: boolean;
}

const bare = (title: string) => title.toLowerCase().replace(/^(add|toggle|open)\s+/, '').replace(/…$/, '');

/** 2 when the words are the command's name, 1 when a word of the name begins with them, else 0. */
function names(query: string, title: string): 0 | 1 | 2 {
    const said = query.trim().toLowerCase();
    if (!said) return 0;
    const name = bare(title);
    // The name of an add-on does not name taking it out: only the words that say so do.
    if (/^take out\s/i.test(title) && !title.toLowerCase().startsWith(said)) return 0;
    if (name === said || title.toLowerCase() === said) return 2;
    return title.toLowerCase().startsWith(said) || name.split(/\s+/).some((word) => word.startsWith(said)) || name.startsWith(said) ? 1 : 0;
}

/** Whether another name for it begins with the words: two letters at least, for one is no name yet. */
const isCalled = (said: string, action: Action): boolean => said.length > 1 && (action.aka ?? []).some((name) => name.startsWith(said.toLowerCase()));

export function fittingCommands(query: string, ctx: ActionCtx): Fitting[] {
    const said = query.trim();
    if (!said) return [];
    const learned = usePaletteLearningStore.getState();
    const winner = learned.prefixWins[said.slice(0, 3).toLowerCase()];
    const tempo = tempoSaid(said);
    if (tempo) return [{ action: tempo, named: true }];
    const all = queryActions(ctx, { surface: 'palette' })
        .filter((action) => !action.disabledReason && (!action.away || said.length >= AWAY_FROM) && (names(said, action.title) || isCalled(said, action) || (action.keywords ?? []).some((word) => word.toLowerCase().startsWith(said.toLowerCase()))))
        .map((action) => {
            const key = action.frecencyKey ?? action.id;
            const fits = score(said, `${action.title} ${action.group} ${(action.keywords ?? []).join(' ')}`);
            const named = names(said, action.title);
            const called = isCalled(said, action);
            const adds = action.kind !== undefined;
            // What is not here comes after what is, and only its whole name means it.
            if (action.away) return { action, named: named === 2, worth: (named === 2 ? 6e5 : named * 1e3 - 1e6) + fits };
            // A name beats another name for it, that a habit, a habit what can be added, what is on the shelf first, and that what the app does.
            return { action, named: named > 0 || called, worth: named * 1e6 + (called ? 5e5 : 0) + (key === winner ? 1e5 : 0) + (adds ? 5e4 : 0) + (SHELF.includes(action.id) ? 2e4 : 0) + fits + learned.scoreFor(key, ctx) };
        })
        .sort((a, b) => b.worth - a.worth);
    const shown = new Set([...all.filter(({ action }) => !action.away).slice(0, MOST), ...all.filter(({ action }) => action.away).slice(0, MOST_AWAY)]);
    return all
        .filter((one) => shown.has(one))
        .map(({ action, named }) => ({ action, named }));
}

/** What it is called where it is clear that a press adds it. */
export const nameOf = (action: Action): string => action.title.replace(/^Add /, '');

/**
 * What can be added before a word is typed: what was copied, the shelf, and
 * under it what else the person adds, most of all first, and what their
 * add-ons and plugins bring.
 */
export function firstCommands(ctx: ActionCtx): Fitting[] {
    const { scoreFor } = usePaletteLearningStore.getState();
    const all = new Map(queryActions(ctx, { surface: 'palette' }).filter((action) => !action.disabledReason && !action.away).map((action) => [action.id, action]));
    const habit = (action: Action) => scoreFor(action.frecencyKey ?? action.id, ctx);
    const first = [PASTE, ...SHELF].flatMap((id) => all.get(id) ?? []);
    const more = [...all.values()].filter((action) => !first.includes(action) && (action.surfaces?.includes('menu') || (action.title.startsWith('Add ') && habit(action) > 0)));
    return [...first, ...more.sort((a, b) => habit(b) - habit(a))].map((action) => ({ action, named: false }));
}

/** The command somebody said the name of, however the recogniser spelt it: "Undo." */
export function commandNamed(said: string, ctx: ActionCtx): Action | undefined {
    const name = said.replace(/[.,!?…。]+$/u, '');
    return fittingCommands(name, ctx).find(({ action }) => names(name, action.title) === 2 || action.aka?.includes(name.trim().toLowerCase()))?.action;
}

export function pickCommand(action: Action, ctx: ActionCtx, query: string): void {
    // Learnt before it runs: running may leave this place.
    usePaletteLearningStore.getState().recordPick(action.frecencyKey ?? action.id, ctx, query);
    action.run(ctx);
}
