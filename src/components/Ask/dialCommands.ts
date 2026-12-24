/**
 * A dial turned by saying what is wanted: "more reverb", "a bit less delay",
 * "brighter", "more cutoff on synth". It goes one step at a time, so it is said again
 * until it sounds right, and each step is one of undo.
 */

import { nodeName } from '../../engine/registry';
import type { GraphNode, NodeData } from '../../engine/types';
import { heldBy, turnedBy } from '../../core/coreDevices';
import { useCoreRuntime } from '../../core/coreRuntime';
import { isInstrument } from '../../core/keyboardInHand';
import { CORE_DRIVEN_KEY, CORE_KIND_KEY, isMoving, swayOf } from '../../core/nodeKeys';
import type { KindPort } from '../../core/protocol';
import { dialAt, placeOnDial } from '../../song/automation';
import { movedBySong, turnInSong, valueInSong } from '../../song/turns';
import type { Action } from '../../store/commandRegistry';
import { useGraphStore } from '../../store/graphStore';
import { cardCalled, cardsInSight } from './cardCommands';

/** How far one saying goes, of the way a dial has: a bit, as it is said, a lot. */
const [BIT, STEP, LOT] = [0.05, 0.1, 0.25];

/** The dial that is how much there is of a card, the first it has of these. */
const HOW_MUCH = ['mix', 'drive', 'depth', 'ratio', 'amount', 'level', 'gain'];
/** Other words for a dial, where a card has none of that name. */
const CALLED: Readonly<Record<string, readonly string[]>> = {
    brightness: ['tone', 'cutoff', 'high'], treble: ['high', 'tone'], highs: ['high', 'tone'], mids: ['mid'], lows: ['low'],
    reverb: ['room'], echo: ['mix'], effect: ['mix'], wet: ['mix'], speed: ['rate'], volume: ['level', 'gain'], decay: ['release'], echoes: ['feedback'], repeats: ['feedback'],
};
/** What a word asks for, and which way. */
const WISHES: Readonly<Record<string, readonly [dial: string, way: 1 | -1]>> = {
    brighter: ['brightness', 1], sharper: ['brightness', 1], darker: ['brightness', -1], warmer: ['brightness', -1], mellower: ['brightness', -1], duller: ['brightness', -1],
    longer: ['release', 1], shorter: ['release', -1], wetter: ['wet', 1], drier: ['wet', -1], dryer: ['wet', -1],
};

const kindId = (node: GraphNode) => String((node.data as Record<string, unknown>)[CORE_KIND_KEY]);
const kinds = () => useCoreRuntime.getState().binding?.session.kinds;
const inputs = (node: GraphNode) => kinds()?.get(kindId(node))?.in ?? [];
const spoken = (port: string) => port.replaceAll('_', ' ');

type Dial = KindPort & { min: number; max: number };
/** Turned by how much, not set to one of a few. */
const turns = (port: KindPort): port is Dial => port.flow === 'value' && port.min !== undefined && port.max !== undefined && typeof port.default === 'number' && !port.choices;

/** The dial of a card that goes by this name, or by another word for it. */
function dialOf(node: GraphNode, name: string): Dial | undefined {
    const dials = inputs(node).filter(turns);
    for (const word of [name, ...(CALLED[name] ?? [])]) {
        const found = dials.find((port) => spoken(port.name) === word);
        if (found) return found;
    }
    return undefined;
}
const howMuch = (node: GraphNode): Dial | undefined => HOW_MUCH.map((name) => inputs(node).filter(turns).find((port) => port.name === name)).find(Boolean);

/** Where a dial is, and what sets it: nothing where a cable turns it that no hand can. */
function handOn(node: GraphNode, port: Dial): { now: number; set: (value: number) => void } | undefined {
    const { binding } = useCoreRuntime.getState();
    const data = node.data as Record<string, unknown>;
    const ref = `${node.id}.${port.name}`;
    const sung = movedBySong(ref) ? valueInSong(ref) : undefined;
    if (sung !== undefined) return { now: sung, set: (value) => void turnInSong(ref, value) };
    const own = Number(data[port.name] ?? port.default);
    const from = (data[CORE_DRIVEN_KEY] as Record<string, string> | undefined)?.[port.name];
    const write = (value: number) => useGraphStore.getState().updateNodeData<NodeData>(node.id, { [port.name]: value });
    if (!from || isMoving(swayOf(data, port.name), from)) return { now: own, set: write };
    const by = binding && turnedBy(binding, node.id, from);
    const given = Number(binding?.session.values.get(by?.from ?? (binding && heldBy(binding, node.id, from)) ?? '') ?? NaN);
    // A knob of a device that nobody turned yet leaves the dial where it is.
    const now = Number.isFinite(given) ? given : by ? own : undefined;
    return now === undefined ? undefined : { now, set: by ? by.turn : write };
}

/** The card and its dial that `what` means: of the card that is named or chosen, of the one that is called so, or of the only one that has it. */
function meant(what: string, where: string | undefined): { node: GraphNode; port: Dial } | undefined {
    const cards = cardsInSight();
    const { selectedNodeIds } = useGraphStore.getState();
    const chosen = selectedNodeIds.size === 1 ? cards.find(({ id }) => selectedNodeIds.has(id)) : undefined;
    const named = where === undefined ? undefined : cardCalled(where);
    if (where !== undefined && !named) return undefined;
    const on = named ?? chosen;
    const there = on && dialOf(on, what);
    if (there) return { node: on, port: there };
    if (named) return undefined;
    const itself = cardCalled(what);
    const much = itself && howMuch(itself);
    if (much) return { node: itself, port: much };
    // Of what every instrument has, the one that plays alone is meant.
    const having = cards.flatMap((node) => {
        const port = dialOf(node, what);
        return port ? [{ node, port }] : [];
    });
    const played = having.filter(({ node }) => isInstrument(kinds()?.get(kindId(node))));
    return having.length === 1 ? having[0] : played.length === 1 ? played[0] : undefined;
}

const THE = '(?:(?:the|my|this|that) )?';
const FAR = 'a bit|a little|a touch|slightly|a lot|much|way';
const HOW_FAR = `(?:(${FAR}) )?`;
const MORE = new RegExp(`^${HOW_FAR}(more|less) ${THE}(.+?)(?: (?:on|in|for|to|from) ${THE}(.+))?$`);
const TURN = new RegExp(`^(?:(?:turn|bring) (up|down)|(increase|raise)|(?:decrease|reduce|lower)) ${THE}(.+?)(?: (?:on|in|for|of) ${THE}(.+))?$`);
/** "bass up", "turn the bass down a bit": not the octave or the key, which have a command. */
const UP = new RegExp(`^(?:(?:turn|bring|take) )?${THE}(?!(?:octave|semitone|half step|key|transpose|tempo|bpm|speed)\\b)(.+?) (up|down)(?: (${FAR}))?$`);
const WISH = new RegExp(`^(?:make )?(?:it |${THE}(?!(?:${FAR}) )(.+?) )?${HOW_FAR}(${Object.keys(WISHES).join('|')})(?: ${THE}(.+))?$`);

/** All that is heard, louder or quieter: "louder", "turn it down a bit", "master volume up". */
const LOUD = new RegExp(`^(?:make )?(?:(it|everything|the song|(?:the )?master) )?${HOW_FAR}(louder|quieter|softer)$`);
/** One card louder or quieter: "drums louder", "make the bass a bit quieter", "louder drums". */
const ITS_LOUDNESS = new RegExp(`^(?:make )?(?:${THE}(.+?) ${HOW_FAR}(louder|quieter|softer)|(louder|quieter|softer) ${THE}(.+))$`);
const VOLUME = /^(?:turn (up|down) (it|everything|the song|(?:the )?(?:master )?volume|(?:the )?master)|(?:turn )?(it|everything|the song|(?:the )?(?:master )?volume|(?:the )?master) (up|down))(?: (a bit|a little|a touch|a lot))?$/;

/** The chosen instrument or effect, where it has a level of its own and not all is meant; else the speaker. */
function loudness(all: boolean): { node: GraphNode; port: Dial } | undefined {
    const cards = cardsInSight();
    const { selectedNodeIds } = useGraphStore.getState();
    const chosen = !all && selectedNodeIds.size === 1 ? cards.find(({ id }) => selectedNodeIds.has(id)) : undefined;
    const speaker = cards.filter((node) => kindId(node) === 'audio.out').at(-1);
    for (const node of [chosen, speaker]) {
        const port = node && dialOf(node, 'volume');
        if (port) return { node, port };
    }
    return undefined;
}

/** What the words turn, if they turn something that is there. */
export function dialSaid(words: string): Action | undefined {
    const said = words.trim().toLowerCase().replace(/\s+/g, ' ');
    let [far, what, where, way] = ['', '', undefined as string | undefined, 1];
    const more = MORE.exec(said);
    const turn = TURN.exec(said);
    const wish = WISH.exec(said);
    const loud = LOUD.exec(said);
    const volume = VOLUME.exec(said);
    const up = volume ? null : UP.exec(said);
    const its = loud ? null : ITS_LOUDNESS.exec(said);
    const of = loud?.[1] ?? volume?.[2] ?? volume?.[3];
    if (loud) [far, way] = [loud[2] ?? '', loud[3] === 'louder' ? 1 : -1];
    else if (volume) [far, way] = [volume[5] ?? '', (volume[1] ?? volume[4]) === 'up' ? 1 : -1];
    else if (its) [far, what, way] = [its[2] ?? '', (its[1] ?? its[5])!, (its[3] ?? its[4]) === 'louder' ? 1 : -1];
    else if (wish) [far, [what, way], where] = [wish[2] ?? '', WISHES[wish[3]!]! as [string, number], wish[1] ?? wish[4]];
    else if (more) [far, what, where, way] = [more[1] ?? '', more[3]!, more[4], more[2] === 'more' ? 1 : -1];
    else if (turn) [what, where, way] = [turn[3]!, turn[4], turn[1] === 'up' || turn[2] ? 1 : -1];
    else if (up) [what, way, far] = [up[1]!, up[2] === 'up' ? 1 : -1, up[3] ?? ''];
    else return undefined;
    const found = loud || volume ? loudness(/everything|song|master/.test(of ?? '')) : meant(what, where);
    const hand = found && handOn(found.node, found.port);
    if (!found || !hand) return undefined;
    const { node, port } = found;
    const by = way * (/bit|little|touch|slightly/.test(far) ? BIT : far ? LOT : STEP);
    return {
        id: 'card.turn', title: `Turn ${way > 0 ? 'up' : 'down'} ${spoken(port.name)} of ${nodeName(node)}`, group: 'Canvas', aka: [said], targets: ['global'], surfaces: ['palette'],
        run: () => {
            const { now, set } = handOn(useGraphStore.getState().nodes.get(node.id) ?? node, port) ?? hand;
            const next = dialAt(port, placeOnDial(port, now) + by);
            // What counts goes on by one at least.
            set(port.step ? Math.max(port.min, Math.min(port.max, now + way * Math.max(port.step, Math.round(Math.abs(next - now) / port.step) * port.step))) : next);
        },
    };
}
