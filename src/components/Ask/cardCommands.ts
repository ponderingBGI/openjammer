/**
 * What is done to a card by its name: "remove the piano", "open drums", "mute
 * mic", "reverb on drums". Read from the words, and not offered while only the name is typed:
 * that adds one.
 */

import { toast } from 'sonner';
import { nodeName } from '../../engine/registry';
import type { GraphNode, NodeData } from '../../engine/types';
import { wordsForKind } from '../../core/kindWords';
import { goesOnAWire } from '../../core/kindActions';
import { isInstrument } from '../../core/keyboardInHand';
import { playInstrument } from '../../core/names';
import { AUDIO_IN_KIND, CORE_DRIVEN_KEY, CORE_KIND_KEY } from '../../core/nodeKeys';
import { kindLabel } from '../../core/projection';
import { splitStoreId } from '../../core/coreGroups';
import { cue, CUE_KIND } from '../../core/cue';
import { inWebCore } from '../../core/coreSwitch';
import { isSound, isSource, SWITCH } from '../../core/passes';
import { recordedOf } from '../../core/recorded';
import { useCoreLive, type CoreTake } from '../../core/coreLiveStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import type { CoreSession } from '../../core/CoreSession';
import { canPress, pressCard, takesNow, type Press, RECORDER_KIND } from '../../core/takePress';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { recordNow } from '../../song/recordNow';
import { useArrangementStore } from '../../store/arrangementStore';
import type { Action } from '../../store/commandRegistry';
import { useGraphStore } from '../../store/graphStore';
import { canvasVerbs } from '../Canvas/canvasVerbs';
import { goInside } from '../Canvas/goInside';
import { joining } from '../Canvas/leanIn';
import { nameCard } from '../Nodes/naming';
import { isOn, switchEffects } from '../Nodes/switchEffects';

const graph = () => useGraphStore.getState();
const kindOf = (node: GraphNode) => String((node.data as Record<string, unknown>)[CORE_KIND_KEY]);

/** How a card is muted that has a button for it. */
interface Mutes {
    is: (data: Record<string, unknown>) => boolean;
    to: (mute: boolean) => Partial<NodeData>;
}
const MUTES: Readonly<Record<string, Mutes>> = {
    'audio.in': { is: ({ mute }) => Number(mute ?? 0) >= 0.5, to: (mute) => ({ mute: mute ? 1 : 0 }) as Partial<NodeData> },
    'audio.out': { is: ({ isMuted }) => isMuted === true, to: (isMuted) => ({ isMuted }) as Partial<NodeData> },
};

const SILENCES: Mutes = { is: (data) => Number(data[SWITCH] ?? 1) < 0.5, to: (mute) => ({ [SWITCH]: mute ? 0 : 1 }) as Partial<NodeData> };
/** How this one is muted: by its own button, or by the switch of what makes a sound. */
const muteOf = (node: GraphNode) => MUTES[kindOf(node)] ?? (isSource(useCoreRuntime.getState().binding?.session.kinds.get(kindOf(node))) ? SILENCES : undefined);

const soundsThere = () => cardsInSight().filter((node) => muteOf(node) === SILENCES);
const isSilent = (node: GraphNode): boolean => SILENCES.is(node.data as Record<string, unknown>);
/** Whether something in sight that makes a sound was silenced. */
export const someSilent = (): boolean => soundsThere().some(isSilent);
/** Of what makes a sound in sight only this one is heard, or without one all of it, as one step to undo. */
export function hearOnly(node?: GraphNode): void {
    graph().beginGesture();
    try {
        for (const one of soundsThere()) {
            const mute = node !== undefined && one.id !== node.id;
            if (isSilent(one) !== mute) graph().updateNodeData(one.id, SILENCES.to(mute));
        }
    } finally {
        graph().endGesture();
    }
}

const speakers = () => graph().getNodesAtLevel(null).filter((node) => kindOf(node) === 'audio.out');
/** Whether some speaker is muted, or is not. */
export const speakerIs = (muted: boolean): boolean => speakers().some((node) => MUTES['audio.out']!.is(node.data as Record<string, unknown>) === muted);
/** Every speaker at once, as one step to undo. */
export function muteSpeakers(mute: boolean): void {
    graph().beginGesture();
    try {
        for (const { id } of speakers()) graph().updateNodeData(id, MUTES['audio.out']!.to(mute));
    } finally {
        graph().endGesture();
    }
}

/** The speaker with its volume, close by. */
export function openSpeaker(): void {
    const speaker = speakers().at(-1);
    if (speaker) VERBS.Open.run(speaker);
}

/** The button of that name on a looper or a recorder. What could not be done is said where the words were. */
const pressed = (press: Press) => (node: GraphNode): void => {
    const session = useCoreRuntime.getState().binding?.session;
    if (session) void pressCard(session, press, kindOf(node), node.id).then(({ refused, shut }) => {
        const why = refused.join('; ') || shut?.why;
        if (why) toast.error(why);
    });
};
const can = (press: Press) => (node: GraphNode): boolean => canPress(press, kindOf(node), node.id);

/** Whether the headphones can hear that card: it has a sound, and this engine has headphones. Without a card they can come by themselves. */
export const canCue = (node?: GraphNode): boolean => !inWebCore() && (!node || splitStoreId(node.id).holder === null && Boolean(useCoreRuntime.getState().binding?.session.kinds.get(kindOf(node))?.out.some(isSound)));
/** Hear a card in the headphones, or no more; without one, the headphones alone. */
export function cueCard(card?: GraphNode): void {
    const { binding } = useCoreRuntime.getState();
    if (binding) void (card ? cue(binding, card) : binding.addWanted(CUE_KIND));
}

/** The recorder at the top that hears what the speaker does, for no cable goes into it. */
const mixRecorder = () => graph().getNodesAtLevel(null).find((node) => kindOf(node) === RECORDER_KIND && node.ports.some(({ id, follows }) => id === 'audio' && follows) && !useCoreRuntime.getState().binding?.session.patch.wires.has(`${node.id}.audio`));
/** With two speakers nobody knows which is meant. */
export const canRecordMix = (): boolean => {
    const recorder = mixRecorder();
    if (speakers().length !== 1) return false;
    return recorder ? !takesNow(RECORDER_KIND, recorder.id) : useCanvasNavigationStore.getState().currentViewNodeId === null;
};
/** Record all that is heard, and what joins it on the way: a set, a jam. The recorder comes by itself where there is none. */
export async function recordMix(): Promise<void> {
    const { binding } = useCoreRuntime.getState();
    const id = mixRecorder()?.id ?? await binding?.addWanted(RECORDER_KIND);
    const recorder = id ? graph().nodes.get(id) : undefined;
    if (recorder) pressed('Record')(recorder);
}

/** The newest take of the recorders in sight, of the chosen one first, and its number there. */
export function newestTake(): { take: CoreTake; number: number } | null {
    const { takes } = useCoreLive.getState();
    const recorders = cardsInSight().filter(({ id }) => takes[id]?.length);
    const { selectedNodeIds } = graph();
    const of = recorders.find(({ id }) => selectedNodeIds.has(id)) ?? recorders.at(-1);
    const all = of ? takes[of.id]! : [];
    return all.length ? { take: all.at(-1)!, number: all.length } : null;
}
/** `run` with that take, where there is one. */
export function withTake(run: (session: CoreSession, take: CoreTake, number: number) => unknown): void {
    const session = useCoreRuntime.getState().binding?.session;
    const newest = newestTake();
    if (session && newest) void run(session, newest.take, newest.number);
}

/** The loopers and recorders in sight that take something in now. */
export const cardsTaking = (): GraphNode[] => cardsInSight().filter((node) => takesNow(kindOf(node), node.id));
/** End those takes, each as its own button does. The one of the whole set goes on while another ends, a loop or, with `other`, the song's. */
export function endTakes(other: boolean): void {
    const [taking, set] = [cardsTaking(), mixRecorder()?.id];
    const parts = taking.filter(({ id }) => id !== set);
    (other || parts.length ? parts : taking).forEach(pressed('Stop'));
}

/** An effect that its own button takes out of the sound, and no cable does. */
const switchable = (node: GraphNode): boolean => {
    const kind = useCoreRuntime.getState().binding?.session.kinds.get(kindOf(node));
    return Boolean(kind?.switched) && !isSource(kind) && !(node.data as { [CORE_DRIVEN_KEY]?: Record<string, unknown> })[CORE_DRIVEN_KEY]?.[SWITCH];
};

/** What is said before the name (`said`: "mute drums"), or behind it (`after`: "drums off", "turn the drums off"). */
interface CardVerb {
    said: string;
    after?: string;
    run: (node: GraphNode) => void;
    can?: (node: GraphNode) => boolean;
}
const VERBS: Readonly<Record<'Remove' | 'Duplicate' | 'Rename' | 'Open' | 'Cue' | 'Mute' | 'Solo' | 'Unmute' | 'Switch off' | 'Switch on' | 'Play' | 'Record' | 'Stop' | 'Clear', CardVerb>> = {
    Remove: { said: 'remove|delete|erase|throw away|get rid of', run: ({ id }) => { graph().selectNodes([id]); canvasVerbs.remove(); } },
    Duplicate: { said: 'duplicate|copy|double', run: ({ id }) => { graph().selectNodes([id]); canvasVerbs.duplicate(); } },
    Rename: { said: 'rename|name', run: ({ id }) => nameCard(id) },
    Open: { said: 'open|show|go to|look at|find|zoom to|zoom in on', run: (node) => { graph().selectNodes([node.id]); goInside(node); } },
    Cue: { said: 'cue|cue up|pre-listen to|pre listen to|prelisten to|listen to in headphones', run: cueCard, can: canCue },
    // Before Record: "start looper" plays the loop where there is one.
    Play: { said: 'play|start|resume', run: pressed('Play'), can: can('Play') },
    // Chosen, it has the keyboard: what is played now is what is recorded. A microphone is sung into.
    Record: {
        said: 'record on|record into|record with|record|overdub on|overdub|start',
        run: (node) => {
            if (can('Record')(node)) return pressed('Record')(node);
            graph().selectNodes([node.id]);
            recordNow(node.id);
        },
        can: (node) => can('Record')(node) || (!useArrangementStore.getState().isRecording && (kindOf(node) === AUDIO_IN_KIND || isInstrument(useCoreRuntime.getState().binding?.session.kinds.get(kindOf(node))))),
    },
    Stop: { said: 'stop recording on|stop|end', run: pressed('Stop'), can: can('Stop') },
    Clear: { said: 'clear|empty|wipe', run: pressed('Clear'), can: can('Clear') },
    Mute: { said: 'mute|silence|turn off|switch off|no', after: 'off|out', run: (node) => graph().updateNodeData(node.id, muteOf(node)!.to(true)), can: (node) => muteOf(node)?.is(node.data as Record<string, unknown>) === false },
    Solo: { said: 'solo|only|just', after: 'solo|only|alone', run: hearOnly, can: (node) => muteOf(node) === SILENCES && soundsThere().some((one) => isSilent(one) === (one.id === node.id)) },
    Unmute: { said: 'unmute|bring back|bring in|turn on|switch on', after: 'on|in|back|back in|back on', run: (node) => graph().updateNodeData(node.id, muteOf(node)!.to(false)), can: (node) => muteOf(node)?.is(node.data as Record<string, unknown>) === true },
    'Switch off': { said: 'bypass|turn off|switch off|take off|disable|no', after: 'off|out', run: ({ id }) => void switchEffects([id]), can: (node) => switchable(node) && isOn(node) },
    'Switch on': { said: 'turn on|switch on|turn back on|enable|bring back|bring in', after: 'on|in|back|back in|back on', run: ({ id }) => void switchEffects([id]), can: (node) => switchable(node) && !isOn(node) },
};

/** 3 when `said` is the card's name, 2 when it is another word for what it is or the sort it names ("bass" of a double bass), 1 when its name begins so. */
function called(said: string, node: GraphNode): number {
    const name = nodeName(node).toLowerCase();
    if (name === said) return 3;
    if (kindLabel(kindOf(node)).toLowerCase() === said || wordsForKind(kindOf(node)).includes(said) || name.endsWith(` ${said}`)) return 2;
    return name.startsWith(said) ? 1 : 0;
}

export interface CardSaid {
    action: Action;
    /** The words say the whole name, not only how it begins. */
    whole: boolean;
}

/** The cards of the level the person is at. */
export const cardsInSight = (): GraphNode[] => graph().getNodesAtLevel(useCanvasNavigationStore.getState().currentViewNodeId);

/** The card that is meant, of those in sight: of two with one name the chosen one, else the last that was added. */
function cardNamed(name: string, can?: (node: GraphNode) => boolean): { node: GraphNode; worth: number } | undefined {
    const { selectedNodeIds } = graph();
    let best: { node: GraphNode; worth: number } | undefined;
    for (const node of cardsInSight()) {
        const fits = can?.(node) === false ? 0 : called(name, node);
        const worth = fits && fits + (selectedNodeIds.has(node.id) ? 0.5 : 0);
        if (worth && worth >= (best?.worth ?? 0)) best = { node, worth };
    }
    return best;
}
/** The same, by its whole name only. */
export const cardCalled = (name: string): GraphNode | undefined => {
    const best = cardNamed(name);
    return best && best.worth >= 2 ? best.node : undefined;
};

/** What the words do to a card that is in sight. */
export function cardSaid(words: string): CardSaid | undefined {
    const said = words.trim().toLowerCase().replace(/\s+/g, ' ');
    for (const [does, { said: verbs, after, run, can }] of Object.entries(VERBS)) {
        const name = new RegExp(`^(?:${verbs}) (?:the |my )?(.+)$`).exec(said)?.[1] ?? (after && new RegExp(`^(?:(?:turn|switch|bring|take|put) )?(?:the |my )?(.+?) (?:${after})$`).exec(said)?.[1]);
        if (!name) continue;
        const best = cardNamed(name, can);
        if (!best) continue;
        const { node, worth } = best;
        return {
            whole: worth >= 2,
            action: { id: `card.${does.toLowerCase().replace(' ', '-')}`, title: `${does} ${nodeName(node)}`, group: 'Canvas', ...(worth >= 2 && { aka: [said] }), targets: ['global'], surfaces: ['palette'], run: () => run(graph().nodes.get(node.id) ?? node) },
        };
    }
    return undefined;
}

const THE = '(?:(?:the|a|an|some|my) )?';
const PUT = new RegExp(`^(?:(?:put|add) )?${THE}(.+?) (?:on|onto|to|after|behind) ${THE}(.+)$`);
const REPLACE = new RegExp(`^(?:replace|swap|change|turn) ${THE}(.+?) (?:with|for|to|into) ${THE}(.+)$`);
const JOIN = new RegExp(`^(?:connect|plug|wire|patch|send|route) ${THE}(.+?) (?:to|into|through|with) ${THE}(.+)$`);

/** How the words can be an effect and the card it goes on: "reverb on the drums", and without a word between them "reverb drums", "drums reverb", "duck the bass". */
function effectAndCard(said: string): [effect: string, card: string][] {
    const [, what, where] = PUT.exec(said) ?? [];
    if (what && where) return [[what, where]];
    const words = said.split(' ');
    return words.slice(1).flatMap((_, at): [string, string][] => {
        const [before, after] = [words.slice(0, at + 1).join(' '), words.slice(at + 1).join(' ').replace(new RegExp(`^${THE}`), '')];
        return [[before, after], [after, before]];
    });
}

/**
 * What the words do with a card and another thing: "put reverb on the drums",
 * "replace synth with piano", "connect synth to looper". Only whole names are
 * meant. `adding` finds what a name adds, `best` the first of what fits it: which guitar comes is no matter, that one comes is.
 */
export function pairSaid(words: string, adding: (name: string) => Action | undefined, best = adding): Action | undefined {
    const said = words.trim().toLowerCase().replace(/\s+/g, ' ');
    const command = (id: string, title: string, run: Action['run']): Action => ({ id: `card.${id}`, title, group: 'Canvas', aka: [said], targets: ['global'], surfaces: ['palette'], run });
    const kinds = useCoreRuntime.getState().binding?.session.kinds;
    const plain = (action: Action) => action.title.replace(/^Add /, '');

    const [, one, other] = JOIN.exec(said) ?? [];
    const [from, to] = [one && cardCalled(one), other && cardCalled(other)];
    if (from && to && from !== to) {
        const pairs = joining(from, to, [...graph().connections.values()], true);
        if (pairs.length) return command('connect', `Connect ${nodeName(from)} to ${nodeName(to)}`, () => {
            graph().beginGesture();
            try {
                for (const [output, input] of pairs) graph().addConnection(from.id, output, to.id, input);
            } finally {
                graph().endGesture();
            }
        });
    }

    const [, old, fresh] = REPLACE.exec(said) ?? [];
    const card = old && cardCalled(old);
    const instead = card && fresh ? adding(fresh) ?? best(fresh) : undefined;
    if (card && instead?.kind && instead.plays && instead.kind !== kindOf(card) && kinds?.get(kindOf(card))?.in.some(({ name }) => name === 'notes')) {
        const { kind } = instead;
        return command('replace', `Replace ${nodeName(card)} with ${plain(instead)}`, () => void playInstrument(card.id, recordedOf(kind) ?? { kind, name: plain(instead), sets: {} }));
    }

    for (const [what, where] of effectAndCard(said)) {
        const under = cardCalled(where);
        const effect = under && adding(what);
        const spec = effect?.kind && kinds?.get(effect.kind);
        // It goes behind the card that is chosen, as when it is added by hand.
        if (under && effect && spec && goesOnAWire(spec)) return command('put', `${plain(effect)} on ${nodeName(under)}`, (ctx) => effect.run({ targetKinds: [], ...ctx, selectedIds: [under.id], node: under }));
    }
    return undefined;
}
