/**
 * The commands that fit what is being typed, best first: how well the words
 * fit, and what the person picks most. A plain name ("reverb", "undo") is a
 * command; a sentence is an ask.
 */

import { kindActionId } from '../../core/kindActions';
import { PASTE } from '../Canvas/canvasVerbs';
import { queryActions, type Action, type ActionCtx } from '../../store/commandRegistry';
import type { Option } from '../../store/setting';
import { usePaletteLearningStore } from '../../store/paletteLearningStore';
import { score } from '../../store/paletteScore';
import { cardSaid, pairSaid } from './cardCommands';
import { dialSaid } from './dialCommands';
import { keysSaid } from './keysCommands';
import { soundCommands } from './soundCommands';
import { keySaid, panSaid, timeSaid } from './songCommands';
import { allShortcuts, shortcutActions } from '../Settings/settings';
import { orderOf } from '../../core/families';
import { CATEGORIES } from '../../store/setting';
import { actionsIn, placeIn, scopeSaid, SCOPES, type Scope, type Scoped } from './narrower';

/** How many are shown at once. */
const MOST = 5;

/**
 * What can be pulled off the shelf, four to a row: what is played, what else
 * sounds, and what is done to it. Always at the same places,
 * so the hand learns them, and also while the add-on it comes with is not on:
 * picking it brings that.
 */
const SHELF = [
    ...['keys.in', 'instrument.synth', 'instrument.piano', 'instrument.drums'].map(kindActionId),
    ...['audio.sampler', 'audio.in', 'audio.looper', 'note.steps'].map(kindActionId),
    ...['audio.filter', 'audio.distortion', 'audio.delay', 'audio.reverb', 'ctl.morph'].map(kindActionId),
];

/** How many that would be fetched first are shown with them, from how many letters on. */
const MOST_AWAY = 3;
const AWAY_FROM = 3;

export interface Fitting {
    action: Action;
    /** The words name it: Enter runs it rather than asking. */
    named: boolean;
}

/** "hi-hat" and "hi hat" are one word for it. */
const spelt = (words: string) => words.trim().toLowerCase().replace(/[-\s]+/g, ' ');

/** What is typed is held against every command there is: it is spelt once. */
const plainly = new Map<string, string>();
function plain(words: string): string {
    let said = plainly.get(words);
    if (said === undefined) {
        if (plainly.size > 200) plainly.clear();
        plainly.set(words, (said = spelt(words)));
    }
    return said;
}


/** Taking an add-on out is named by "take out" and its name: not by that name alone, nor by "take". */
const takesOut = (title: string) => /^take out\s/i.test(title);

/** A command's words, as they are held against what is said. */
interface Names {
    title: string;
    /** The title without what every one of its sort begins with. */
    bare: string;
    parts: readonly string[];
    takesOut: boolean;
    aka: readonly string[];
    keywords: readonly string[];
    /** Its name and its keywords, each as one word and as the words in them. */
    joined: readonly string[];
    own: readonly string[];
    goodFor: readonly (readonly [word: string, place: number])[];
}

/** There are hundreds of commands and they stay the same from letter to letter: the words of each are made once. */
const known = new WeakMap<Action, Names>();
function namesOf(action: Action): Names {
    let names = known.get(action);
    if (!names) {
        const title = spelt(action.title);
        const bare = title.replace(/^(add|toggle|open)\s+/, '').replace(/…$/, '');
        const out = takesOut(action.title);
        const keywords = (action.keywords ?? []).map(spelt);
        const all = [...(out ? [] : [bare]), ...keywords];
        names = {
            title, bare, keywords, parts: bare.split(' '), takesOut: out, aka: (action.aka ?? []).map(spelt),
            joined: all.map((word) => word.replaceAll(' ', '')), own: all.flatMap((word) => word.split(' ')),
            goodFor: Object.entries(action.goodFor ?? {}).map(([word, place]) => [spelt(word).replaceAll(' ', ''), place] as const),
        };
        known.set(action, names);
    }
    return names;
}

/** 2 when the words are the command's name, 1 when a word of the name begins with them, else 0. */
function names(query: string, action: Action): 0 | 1 | 2 {
    const said = plain(query);
    if (!said) return 0;
    const { title, bare, parts, takesOut } = namesOf(action);
    if (takesOut && !(said.startsWith('take out ') && title.startsWith(said))) return 0;
    if (bare === said || title === said) return 2;
    return title.startsWith(said) || parts.some((word) => word.startsWith(said)) || bare.startsWith(said) ? 1 : 0;
}

/** 2 when the words are another name for it, 1 when one begins with them, else 0: two letters at least, for one is no name yet. */
function calledSo(said: string, action: Action): 0 | 1 | 2 {
    const name = plain(said);
    const others = namesOf(action).aka;
    if (name.length < 2 || !others.some((other) => other.startsWith(name))) return 0;
    return others.includes(name) ? 2 : 1;
}

const together = (words: string) => plain(words).replaceAll(' ', '');

/**
 * What it is, in the words people have for it: one of them begins so, however
 * it is spelt ("lofi"), or each word that is said begins one of its own ("fm synth").
 */
function isSuch(said: string, action: Action): boolean {
    const words = plain(said);
    const { keywords, joined, own } = namesOf(action);
    if (keywords.some((word) => word.startsWith(words))) return true;
    // Fewer letters begin too many words to mean one.
    if (words.length < 3) return false;
    const one = together(said);
    if (joined.some((word) => word.startsWith(one))) return true;
    return words.split(' ').every((word) => own.some((one) => one.startsWith(word)));
}

/** Its place among the best for what is said, the lowest first, a whole word before the beginning of one; none when it is not one of them. */
function placeFor(said: string, action: Action): number | undefined {
    const one = together(said);
    const words = namesOf(action).goodFor.filter(([word]) => word.startsWith(one));
    const whole = words.filter(([word]) => word === one);
    return words.length ? Math.min(...(whole.length ? whole.map(([, place]) => place) : words.map(([, place]) => 1e4 + place))) : undefined;
}

/** "mute the drums", "delete this", "quantize selected notes": the words that only point. */
const POINTING = new Set(['the', 'my', 'this', 'that', 'these', 'those', 'it', 'selected', 'chosen', 'please']);

/** What helps against what is too much of. */
const AGAINST: Readonly<Record<string, string>> = {
    loud: 'quieter', quiet: 'louder', soft: 'louder', fast: 'slower', slow: 'faster', bright: 'darker', sharp: 'darker', harsh: 'darker',
    dark: 'brighter', dull: 'brighter', muddy: 'brighter', dry: 'wetter', wet: 'drier', long: 'shorter', short: 'longer',
};
const TOO = new RegExp(`^(?:(?:it's|that's|is|are|sounds?|(.+?)(?:'s| is| are| sounds?)?) )?(?:(?:a bit|a little|way|much|far|still) )*too (${Object.keys(AGAINST).join('|')})$`);
const TOO_MUCH = /^(?:(?:there is|there's|it has) )?(?:(?:way|far) )?(too much|too little|not enough) (.+)$/;
const NEEDS = /^(.+?) needs? (more|less) (.+)$/;
const WANTED = /^(?:(?:can|could|would|you|i|we|i'd|have|get|give|add|me|us|want|need|needs|like|to|let's) )+((?:(?:a bit|a little|a lot) )?(?:more|less) .+)$/;

/** A complaint as the wish it is: "the drums are too loud" is "drums quieter", "not enough reverb" is "more reverb". */
function wishOf(short: string): string | undefined {
    const said = short.toLowerCase();
    const [, what, how] = TOO.exec(said) ?? [];
    if (how) return [what, AGAINST[how]].filter(Boolean).join(' ');
    const [, much, of] = TOO_MUCH.exec(said) ?? [];
    if (much) return `${much === 'too much' ? 'less' : 'more'} ${of}`;
    const [, card, way, dial] = NEEDS.exec(said) ?? [];
    return WANTED.exec(said)?.[1] ?? (card && `${way} ${dial} on ${card}`);
}

/** The words as they are and, where they say nothing so, without those that only point, and as the wish they come to. */
function waysToSay(query: string): string[] {
    const short = query.replaceAll(',', ' ').replace(/[.!?…\s]+$/u, '').trim().split(/\s+/).filter((word) => !POINTING.has(word.toLowerCase())).join(' ');
    return [...new Set([query, short || query, wishOf(short) ?? query])];
}

export function fittingCommands(query: string, ctx: ActionCtx): Fitting[] {
    const keys = shortcutActions(query, MOST);
    if (keys.length) return keys.map((action) => ({ action, named: true }));
    const found = namedCommands(query, ctx);
    const sounds = soundCommands(query, ctx, !found.length);
    if (!sounds.length) return found.length ? found : mistyped(waysToSay(query).at(-1)!, ctx);
    // The whole name of a sound is meant before what its words could do to a card: "warm pad" is no filter on a card called "Pad".
    const saysAll = ({ action }: Fitting) => waysToSay(query).some((words) => names(words, action) === 2);
    const here = found.filter(({ action }) => !action.away);
    const first = here.some(saysAll) ? [] : sounds.filter(saysAll);
    // What is here comes before what would be fetched first.
    return [...first, ...here, ...sounds.filter((one) => !first.includes(one)), ...found.filter(({ action }) => action.away)];
}

function namedCommands(query: string, ctx: ActionCtx): Fitting[] {
    const [asSaid, ...others] = waysToSay(query);
    const found = commandsFor(asSaid!, ctx);
    if (found.length) return found;
    // Of a sentence only the whole name means it: "fix it" is an ask, not the first thing that begins with "fix".
    for (const words of others) {
        const fits = commandsFor(words, ctx).map((one) => ({ ...one, named: one.named && whole(words, one.action) }));
        if (fits.length) return fits;
    }
    return [];
}

/** From how many letters on a slip is seen: shorter words are often another word. */
const SLIP_FROM = 5;

/** The words with one letter too many, too few or wrong, or two the wrong way round; the first one is right. */
function slipped(said: string, name: string): boolean {
    if (said === name || said[0] !== name[0] || Math.abs(said.length - name.length) > 1) return false;
    let from = 1;
    while (from < said.length && said[from] === name[from]) from++;
    const rest = (words: string, skip: number) => words.slice(from + skip);
    if (said.length !== name.length) return said.length > name.length ? rest(said, 1) === rest(name, 0) : rest(said, 0) === rest(name, 1);
    return rest(said, 1) === rest(name, 1) || (said[from] === name[from + 1] && said[from + 1] === name[from] && rest(said, 2) === rest(name, 2));
}

/** "revreb" and "distorsion": where nothing has the name typed, what is one slip of a finger away from it. */
function mistyped(query: string, ctx: ActionCtx): Fitting[] {
    const said = plain(query);
    if (said.length < SLIP_FROM) return [];
    return queryActions(ctx, { surface: 'palette' })
        .filter((action) => !action.disabledReason && !action.away && [namesOf(action).bare, ...namesOf(action).aka].some((name) => slipped(said, name)))
        .sort((a, b) => Number(SHELF.includes(b.id)) - Number(SHELF.includes(a.id)) || a.title.length - b.title.length)
        .slice(0, MOST)
        .map((action) => ({ action, named: true }));
}

/** The option the words name, "dark mode" or "opus": it is taken, whichever is on now. */
export function optionSaid(query: string, options: readonly Option[]): Option | undefined {
    const said = plain(query);
    if (said.length < 3) return undefined;
    const named = options.filter(({ label, aka = [] }) => [label, ...aka].some((name) => plain(name) === said || plain(name).split(' ').includes(said)));
    return named.length === 1 ? named[0] : undefined;
}

/** The words are the command's name, or what it is called too. */
const whole = (words: string, action: Action): boolean => names(words, action) === 2 || calledSo(words, action) === 2;

/** From how many letters on the first word of a plugin's name can mean it: "six" and "bus" say too little. */
const FIRST_WORD_FROM = 4;

/**
 * "surge" where nothing here has the name: Surge XT is meant, the one plugin
 * to fetch that begins with that word. Not where the word is said of others
 * too ("noise"), other than as their maker's name.
 */
function theOne<One extends { action: Action }>(said: string, found: readonly One[]): One | undefined {
    const word = plain(said);
    if (word.length < FIRST_WORD_FROM || !found[0] || !namesOf(found[0].action).bare.startsWith(`${word} `)) return undefined;
    const others = found.slice(1).filter(({ action }) => !action.away || !plain(action.group).startsWith(word));
    return found[0].action.away && !others.length ? found[0] : undefined;
}

function commandsFor(query: string, ctx: ActionCtx): Fitting[] {
    const said = query.trim();
    if (!said) return [];
    const learned = usePaletteLearningStore.getState();
    const winner = learned.prefixWins[said.slice(0, 3).toLowerCase()];
    const time = timeSaid(said) ?? panSaid(said) ?? keySaid(said);
    if (time) return [{ action: time, named: true }];
    const all = queryActions(ctx, { surface: 'palette' })
        .filter((action) => !action.disabledReason && (!action.away || said.length >= AWAY_FROM || action.keywords?.includes(plain(said))) && (names(said, action) || calledSo(said, action) || isSuch(said, action)))
        .map((action) => {
            const key = action.frecencyKey ?? action.id;
            const fits = score(said, `${action.title} ${action.group} ${(action.keywords ?? []).join(' ')}`);
            const named = names(said, action);
            const called = calledSo(said, action);
            const adds = action.kind !== undefined;
            // What is not here comes after what is, the best for it first, and only its whole name means it, or what `theOne` finds.
            const place = placeFor(said, action);
            if (action.away) return { action, named: named === 2, worth: named === 2 ? 5.5e5 + fits : place !== undefined ? -5e5 - place : named * 1e3 - 1e6 + fits };
            // A name beats another name for it, that a habit, a habit what can be added, what is on the shelf or plays first, and that what the app does.
            // What is known to be good for it comes before what only says it is such.
            // Of a family of plugins the one that plays is meant, then the one with the plainest name.
            return { action, named: named > 0 || called > 0, worth: named * 1e6 + called * 3e5 + (key === winner ? 1e5 : 0) + (adds ? 5e4 : 0) + (SHELF.includes(action.id) || action.plays ? 2e4 : 0) + (place !== undefined ? 3e4 - place : 0) + fits + learned.scoreFor(key, ctx) - namesOf(action).bare.length / 100 };
        })
        .sort((a, b) => b.worth - a.worth);
    const shown = new Set([...all.filter(({ action }) => !action.away).slice(0, MOST), ...all.filter(({ action }) => action.away).slice(0, MOST_AWAY)]);
    const only = theOne(said, all);
    const fitting = all
        .filter((one) => shown.has(one))
        .map((one) => ({ action: one.action, named: one.named || one === only }));
    const card = cardSaid(said);
    // A track is muted by its own name where it has the card's.
    if (card && fitting.some(({ action }) => action.title === card.action.title)) return fitting;
    if (!card) {
        const adding = (name: string) => queryActions(ctx, { surface: 'palette' }).find((action) => action.kind && !action.away && !action.disabledReason && whole(name, action));
        const pair = fitting.length ? undefined : dialSaid(said) ?? pairSaid(plain(said), adding, (name) => commandsFor(name, ctx).find(({ action }) => action.plays && !action.away)?.action) ?? keysSaid(plain(said), adding);
        return pair ? [{ action: pair, named: true }] : fitting;
    }
    // The whole name of a card is meant before how another command begins, and a command's own name before that.
    const first = card.whole && !fitting.some(({ action }) => whole(said, action));
    const one = { action: card.action, named: true };
    return first ? [one, ...fitting] : [...fitting, one];
}

/** What it is called where it is clear that a press adds it. */
export const nameOf = (action: Action): string => action.title.replace(/^Add /, '');

/** Whether what it adds can play on a track of its own. */
export const hasATrack = (action: Action): boolean => action.plays === true || action.kind === 'audio.in';

/**
 * What can be added before a word is typed: what was copied, the shelf, and
 * under it what else the person adds, most of all first, and what their
 * add-ons and plugins bring.
 */
export function firstCommands(ctx: ActionCtx): Fitting[] {
    const { scoreFor } = usePaletteLearningStore.getState();
    const all = new Map(queryActions(ctx, { surface: 'palette' }).filter((action) => !action.disabledReason && !action.away && (!ctx.ownTrack || hasATrack(action))).map((action) => [action.id, action]));
    const habit = (action: Action) => scoreFor(action.frecencyKey ?? action.id, ctx);
    const first = [PASTE, ...SHELF].flatMap((id) => all.get(id) ?? []);
    const more = [...all.values()].filter((action) => !first.includes(action) && (action.surfaces?.includes('menu') || (action.title.startsWith('Add ') && habit(action) > 0)));
    return [...first, ...more.sort((a, b) => habit(b) - habit(a))].map((action) => ({ action, named: false }));
}

/** The command somebody said the name of, however the recogniser spelt it: "Undo." A setting is one only where they said what it is to be, "dark mode": else which way to turn it is the assistant's to hear. */
export function commandNamed(said: string, ctx: ActionCtx): Action | undefined {
    const name = said.replace(/[.,!?…。]+$/u, '');
    for (const words of waysToSay(name)) {
        for (const { action } of commandsFor(words, ctx)) {
            if (!whole(words, action)) continue;
            if (!action.setting) return action;
            const control = action.setting.read();
            const option = control?.is === 'choice' && !control.careful ? optionSaid(words, control.options) : undefined;
            if (control?.is === 'choice' && option) return { ...action, run: () => void control.pick(option.value) };
        }
    }
    return undefined;
}

/** How many sounds of plugins stand with the instruments that are meant. */
const SOUNDS_WITH = 20;

/** "trumpets": all there is of one instrument. */
const single = (word: string) => plain(word).replace(/(?<=[a-z]{3})s$/, '');

/** What the words make the search smaller to: the name of a group of things ("settings", "brass"), or many of one instrument ("trumpets"). */
export function scopeOf(text: string, ctx: ActionCtx): Scoped | undefined {
    const said = scopeSaid(text);
    if (said) return said;
    const one = single(text);
    if (one === plain(text)) return undefined;
    const meant = queryActions(ctx, { surface: 'palette' }).find((action) => !action.away && placeIn(action).startsWith('instruments/') && whole(one, action));
    const [instruments] = SCOPES;
    const family = meant && instruments!.parts.find(({ place }) => place === placeIn(meant));
    return family && { path: [instruments!, family], rest: one };
}

/** Some of what was found, under a name of its own. */
export interface Section {
    name?: string;
    as: 'pictures' | 'rows' | 'tiles';
    things: Fitting[];
}

const isPlugin = ({ kind = '' }: Action) => /^(clap|vst3|au)\./.test(kind);

/** All that is in it and fits the rest of the words, in the order it is offered: what comes with the app as pictures, by family, then plugins, then their sounds. */
export function sectionsIn(scoped: Scoped, ctx: ActionCtx): Section[] {
    const { path, rest } = scoped;
    const [top, part] = path as [Scope, Scope?];
    const { place } = part ?? top;
    const all = place === 'settings/keys' ? allShortcuts() : actionsIn(scoped, ctx);
    const worth = (action: Action) => (rest ? Math.max(names(rest, action), calledSo(rest, action), isSuch(rest, action) ? 0.5 : 0) : 1);
    const things = all.map((action) => ({ action, worth: worth(action) })).filter((one) => one.worth > 0)
        .sort((a, b) => b.worth - a.worth || orderOf(a.action.kind) - orderOf(b.action.kind)).map(({ action }) => ({ action, named: true }));
    if (top.id === 'settings') {
        const order = CATEGORIES.map(({ id }) => `settings/${id}`);
        return sections({ as: part?.id === 'keys' ? 'rows' : 'tiles', things: rest ? things : things.sort((a, b) => order.indexOf(placeIn(a.action)) - order.indexOf(placeIn(b.action))) });
    }
    if (!things.every(({ action }) => action.kind)) return sections({ as: 'rows', things });
    const own = things.filter(({ action }) => !isPlugin(action));
    const families = part || rest || !top.parts.length ? [{ as: 'pictures' as const, things: own }]
        : top.parts.map(({ name, place }) => ({ name, as: 'pictures' as const, things: own.filter(({ action }) => placeIn(action) === place) }));
    const sounds = top.id === 'instruments' && (rest || part) ? soundCommands(rest || single(part!.name), ctx, true, SOUNDS_WITH) : [];
    return sections(...families, { name: 'Plugins', as: 'rows', things: things.filter(({ action }) => isPlugin(action)) }, { name: 'Sounds of your plugins', as: 'rows', things: sounds });
}

const sections = (...all: Section[]) => all.filter(({ things }) => things.length);

export function pickCommand(action: Action, ctx: ActionCtx, query: string): void {
    // Learnt before it runs: running may leave this place.
    usePaletteLearningStore.getState().recordPick(action.frecencyKey ?? action.id, ctx, query);
    action.run(ctx);
}
