/**
 * What a player at the keys asks for by name: the keyboard on or off, two sounds at once ("layer
 * strings"), one for each hand ("split keyboard", "bass left hand"), one again,
 * and an octave up or down.
 */

import { toast } from 'sonner';
import { nodeName } from '../../engine/registry';
import type { NodeData } from '../../engine/types';
import { modeNode, setKeysMode, useCoreKeys } from '../../core/coreKeys';
import { useCoreRuntime } from '../../core/coreRuntime';
import { isInstrument, playerOf } from '../../core/keyboardInHand';
import { goToSound, nextSound } from '../../core/nextSound';
import { CORE_KIND_KEY } from '../../core/nodeKeys';
import { recordedOf } from '../../core/recorded';
import { forKeys, middleOf, underTheKeys, type Part } from '../../core/sharedKeys';
import type { Action } from '../../store/commandRegistry';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { useGraphStore } from '../../store/graphStore';
import { cardCalled } from './cardCommands';
import { hasTunes } from './songCommands';

type On = Part['on'];
type Adding = (name: string) => Action | undefined;

/** The patch, where the keyboard is: inside a group there is none to share. */
const level = () => (useCanvasNavigationStore.getState().currentViewNodeId === null ? useCoreRuntime.getState().binding?.model() : undefined);
const command = (id: string, title: string, run: () => void, more: Partial<Action> = {}): Action => ({ id: `keys.${id}`, title, group: 'Canvas', targets: ['global'], surfaces: ['palette'], run, ...more });

const ofKind = (kind: string): On => ({ kind, ...(recordedOf(kind) && { sets: new Map(Object.entries(recordedOf(kind)!.sets)) }) });
const kindIn = (on: On): string => (typeof on === 'string' ? level()?.patch.nodes.get(on)?.kind ?? '' : on.kind);
const isLow = (on: On): boolean => /bass/.test(kindIn(on)) || (typeof on === 'string' && /bass/i.test(on));

/** The instrument a name means: one that is there, else one that can come. */
function meant(name: string, adding: Adding): { on: On; name: string } | undefined {
    const card = cardCalled(name);
    if (card && forKeys(level()!).includes(card.id)) return { on: card.id, name: titleOf(card.id) };
    const fresh = adding(name);
    return fresh?.kind && fresh.plays ? { on: ofKind(fresh.kind), name: fresh.title.replace(/^Add /, '') } : undefined;
}

const titleOf = (id: string): string => {
    const node = useGraphStore.getState().nodes.get(id);
    return node ? nodeName(node) : id;
};

/** The two that are meant where none are named: those chosen, those the keys play, or the one they play with the last that came, else with one that goes well with it. */
function pair(other: string): On[] {
    const model = level();
    const player = model && playerOf(model);
    if (!model || player === undefined) return [];
    const all = forKeys(model);
    const chosen = all.filter((id) => useGraphStore.getState().selectedNodeIds.has(id));
    const played = underTheKeys(model, player).filter((id) => all.includes(id));
    if (chosen.length === 2) return chosen;
    if (played.length > 1) return played.slice(0, 2);
    const [hand = all.at(-1)] = played;
    if (hand === undefined) return [];
    return [hand, all.filter((id) => id !== hand).at(-1) ?? ofKind(other)];
}

const share = (parts: readonly Part[], label: string) => {
    void useCoreRuntime.getState().binding?.shareKeys(parts, label).then((done) => {
        if (!done) toast.error('Something else plays that instrument');
    });
};
const layer = (ons: readonly On[]) => share(ons.map((on) => ({ on })), 'Layer');
/** The first for the left hand. `at` is the lowest key of the right one. */
const split = ([left, right]: readonly On[], at?: number) => {
    const model = level();
    const player = model && playerOf(model);
    if (!model || player === undefined || left === undefined || right === undefined) return;
    const key = at ?? middleOf(model, player);
    share([{ on: left, high: key - 1 }, { on: right, low: key }], 'Split');
};
/** The bass goes to the left; of two others the one that is played stays right. */
const byHand = ([one, other]: readonly On[]): On[] => (one === undefined || other === undefined ? [] : isLow(one) && !isLow(other) ? [one, other] : underNow() > 1 ? [one, other] : [other, one]);

const playedNow = (): string[] => {
    const model = level();
    const player = model && playerOf(model);
    return model && player !== undefined ? underTheKeys(model, player) : [];
};
const underNow = () => playedNow().length;
const canShare = () => pair('instrument.strings').length === 2;

/** The one that is chosen, else the one the keys play; of two hands the chosen one only. */
function inHand(): string | undefined {
    const model = level();
    const played = playedNow();
    const [chosen, ...more] = useGraphStore.getState().selectedNodeIds;
    if (chosen !== undefined && !more.length && isInstrument(model?.kinds.get(model.patch.nodes.get(chosen)?.kind ?? ''))) return chosen;
    return played.length === 1 ? played[0] : undefined;
}
/** The next sound of the card that is chosen, a plugin's effect too, else of the one in hand. */
function soundMeant(by: 1 | -1) {
    const [chosen, ...more] = useGraphStore.getState().selectedNodeIds;
    return (more.length ? undefined : nextSound(chosen, by)) ?? nextSound(inHand(), by);
}
const OCTAVE = 12;
/** Moves what `id` plays by so many semitones, where it can. */
const moved = (id: string | undefined, by: number): (() => void) | undefined => {
    const data = id === undefined ? undefined : useGraphStore.getState().nodes.get(id)?.data as Record<string, unknown> | undefined;
    const port = level()?.kinds.get(String(data?.[CORE_KIND_KEY]))?.in.find(({ name }) => name === 'transpose');
    const to = Number(data?.transpose ?? port?.default ?? 0) + by;
    if (!port || !data || to > (port.max ?? 48) || to < (port.min ?? -48)) return undefined;
    return () => useGraphStore.getState().updateNodeData<NodeData>(id!, { transpose: to } as Partial<NodeData>);
};

/** The number of the keyboard that is chosen, else the first: the computer's keys play it. */
const keyboardMeant = (): number | undefined => {
    const { modes } = useCoreKeys.getState();
    const chosen = [...useGraphStore.getState().selectedNodeIds].flatMap((id) => modes.get(id) ?? []);
    return chosen[0] ?? (modes.size ? Math.min(...modes.values()) : undefined);
};

export function keysCommands(): Action[] {
    return [
        command('on', 'Keyboard on', () => setKeysMode(keyboardMeant()!), { aka: ['keys on', 'turn on the keyboard', 'turn on the keys', 'turn the keyboard on', 'play the keys', 'play with the keyboard', 'type to play', 'computer keyboard'], enabled: () => modeNode() === null && keyboardMeant() !== undefined }),
        command('off', 'Keyboard off', () => setKeysMode(1), { aka: ['keys off', 'turn off the keyboard', 'turn off the keys', 'turn the keyboard off', 'stop the keys'], enabled: () => modeNode() !== null }),
        command('layer', 'Layer two sounds', () => layer(pair('instrument.strings')), { aka: ['layer', 'layer sounds', 'both', 'play both', 'two sounds at once', 'stack sounds'], enabled: () => canShare() && !(underNow() > 1) }),
        command('split', 'Split keyboard', () => split(byHand(pair('instrument.bass'))), { aka: ['split', 'split keys', 'split the keys', 'split the keyboard', 'keyboard split', 'left hand', 'two hands'], enabled: canShare }),
        command('one', 'One sound on all keys', () => layer(playedNow().slice(-1)), { aka: ['unsplit', 'no split', 'stop split', 'remove split', 'unlayer', 'stop layering', 'one sound'], enabled: () => underNow() > 1 }),
        command('sound.next', 'Next sound', () => void goToSound(soundMeant(1)), { aka: ['next instrument', 'another sound', 'different sound', 'change sound', 'change the sound', 'change instrument', 'try another sound', 'next preset', 'next patch', 'another preset'], enabled: () => soundMeant(1) !== undefined }),
        command('sound.previous', 'Previous sound', () => void goToSound(soundMeant(-1)), { aka: ['previous instrument', 'last sound', 'sound before', 'previous preset', 'previous patch', 'last preset'], enabled: () => soundMeant(-1) !== undefined }),
        // Where there is a tune already, that is what goes up or down (`songCommands.ts`).
        command('octave.up', 'Octave up', () => moved(inHand(), OCTAVE)?.(), { aka: ['up an octave', 'an octave up'], enabled: () => !hasTunes() && moved(inHand(), OCTAVE) !== undefined }),
        command('octave.down', 'Octave down', () => moved(inHand(), -OCTAVE)?.(), { aka: ['down an octave', 'an octave down'], enabled: () => !hasTunes() && moved(inHand(), -OCTAVE) !== undefined }),
    ];
}

const THE = '(?:(?:the|a|an|some|my) )?';
const AND = '(?:and|with|plus|over|under|on top of|on|to|&|\\+)';
const LAYER = new RegExp(`^(?:layer|stack|blend|double) ${THE}(.+?)(?: ${AND} ${THE}(.+))?$`);
const TOGETHER = new RegExp(`^(?:play )?${THE}(.+?) (?:and|with|plus|&|\\+) ${THE}(.+?) (?:together|at once|at the same time)$`);
const SPLIT = new RegExp(`^split (?:the )?(?:keyboard |keys )?(?:between |into |with )?${THE}(.+?)(?: (?:and|with|\\/|&|\\+) ${THE}(.+))?$`);
const SPLIT_AT = /^split (?:the )?(?:keyboard |keys )?at ([a-g])(#|b)? ?(-?\d)$/;
const LEFT = new RegExp(`^(?:put |play )?${THE}(.+?) (?:in |on |with |for |to )?(?:the |my )?left(?: hand| side)?$`);
const RIGHT = new RegExp(`^(?:put |play )?${THE}(.+?) (?:in |on |with |for |to )?(?:the |my )?right(?: hand| side)?$`);
const OTHER = /^(?:a |the |use |try |play )*(?:different|other|change|next) (?:the |my )?(.+?)(?: sound)?$/;
const STEPS = '(?:semitones?|half steps?)';
/** "transpose the piano up", "piano up 2", "bass a semitone down". */
const SEMITONES = new RegExp(`^(transpose |shift )?${THE}(.+?)(?: (a|one|\\d{1,2}) ${STEPS})? (up|down)(?: (?:by )?(a|one|\\d{1,2})(?: ${STEPS})?)?$`);
const OCTAVES = new RegExp(`^${THE}(.+?) (?:an |one )?octave (up|down|higher|lower)$|^octave (up|down) (?:on |for )?${THE}(.+)$`);

/** What the words ask of the keys, with instruments that are there or can come. */
export function keysSaid(words: string, adding: Adding): Action | undefined {
    const said = words.trim().toLowerCase().replace(/\s+/g, ' ');
    const say = (id: string, title: string, run: () => void) => command(id, title, run, { aka: [said] });
    const changed = cardCalled(OTHER.exec(said)?.[1] ?? '');
    const to = nextSound(changed?.id, 1, true);
    if (changed && to) return say('sound.other', `Replace ${nodeName(changed)} with ${to.name}`, () => void goToSound(to));

    const model = level();
    if (!model || playerOf(model) === undefined) return undefined;
    const same = (one: On, other: On | undefined) => typeof one === 'string' && one === other;

    const [, note, sharp, octave] = SPLIT_AT.exec(said) ?? [];
    if (note && canShare()) {
        const key = 'c d ef g a b'.indexOf(note) + (sharp === '#' ? 1 : sharp === 'b' ? -1 : 0) + (Number(octave) + 1) * 12;
        return say('split.at', `Split keyboard at ${note.toUpperCase()}${sharp ?? ''}${octave}`, () => split(byHand(pair('instrument.bass')), key));
    }

    const [, one, other] = TOGETHER.exec(said) ?? LAYER.exec(said) ?? [];
    const first = one ? meant(one, adding) : undefined;
    if (first) {
        const second = other ? meant(other, adding) : undefined;
        if (other ? second && !same(first.on, second.on) : playedNow().length && !playedNow().includes(first.on as string)) {
            const under = second ? [second.on] : playedNow();
            return say('layer.with', `Layer ${first.name} with ${second?.name ?? under.map((id) => titleOf(id as string)).join(' and ')}`, () => layer([...under, first.on]));
        }
    }

    const [, left, right] = SPLIT.exec(said) ?? [];
    const [low, high] = [left && right ? meant(left, adding) : undefined, right ? meant(right, adding) : undefined];
    if (low && high && !same(low.on, high.on)) return say('split.with', `Split keyboard: ${low.name} left, ${high.name} right`, () => split([low.on, high.on]));

    for (const [hand, side] of [[LEFT, 'left'], [RIGHT, 'right']] as const) {
        const name = hand.exec(said)?.[1];
        const wanted = name ? meant(name, adding) : undefined;
        const stays = wanted && playedNow().filter((id) => id !== wanted.on).at(side === 'left' ? -1 : 0);
        if (!wanted || stays === undefined) continue;
        return say(`split.${side}`, `${wanted.name} for the ${side} hand`, () => split(side === 'left' ? [wanted.on, stays] : [stays, wanted.on]));
    }

    const [, card, way, way2, card2] = OCTAVES.exec(said) ?? [];
    const node = cardCalled(card ?? card2 ?? '');
    const up = /up|higher/.test(way ?? way2 ?? '');
    const move = node && moved(node.id, up ? OCTAVE : -OCTAVE);
    if (node && move) return say('octave.of', `${titleOf(node.id)} an octave ${up ? 'up' : 'down'}`, move);

    const [, transpose, named, count, direction, count2 = count] = SEMITONES.exec(said) ?? [];
    const tuned = (transpose || count2) && named ? cardCalled(named) : undefined;
    const by = Number(count2) || 1;
    const shift = tuned && moved(tuned.id, direction === 'up' ? by : -by);
    return tuned && shift ? say('semitones.of', `${titleOf(tuned.id)} ${by} semitone${by > 1 ? 's' : ''} ${direction}`, shift) : undefined;
}
