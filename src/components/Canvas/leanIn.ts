/**
 * Two cards brought near each other lean in, and a cable reaches from one to
 * the other; let go while it touches and they are joined. The cards' move and
 * the cables are one step of undo.
 *
 * Only a card that still waits for a cable on the side that faces the other
 * one leans, so moving a wired patch around joins nothing. What goes where is
 * `joinOf` (`core/cables.ts`).
 */

import { create } from 'zustand';
import type { Connection, GraphNode } from '../../engine/types';
import { coreParts } from '../../core/coreParts';
import { useCoreRuntime } from '../../core/coreRuntime';
import { CORE_KIND_KEY } from '../../core/nodeKeys';
import type { Kind } from '../../core/protocol';
import { Spring } from '../../motion/spring';
import { useCanvasStore } from '../../store/canvasStore';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { useGraphStore } from '../../store/graphStore';
import { carriedTo, letGoIntoCable, useIntoCable } from './intoCable';

export interface Lean {
    source: string;
    target: string;
    /** The sockets it joins, each output's first. The first pair is the cable that is seen to reach. */
    pairs: ReadonlyArray<readonly [output: string, input: string]>;
    /** 0 far, 1 when it touches: then letting go joins them. */
    near: number;
    /** Let go: the cards swing back upright. */
    over?: boolean;
}

export const useLean = create<{ lean: Lean | null }>(() => ({ lean: null }));

/** How far apart two cards are felt, and how near they touch, in canvas pixels. */
const FELT = 150;
const TOUCH = 55;
/** Between two cards that stand side by side this much is no distance. */
const BESIDE = 40;
/** A card laid this far over another is put there, not brought near. */
const OVER = 60;

export interface CardBox { x: number; y: number; width: number }

/** How near the right side of `left` is to the left side of `right`, 0 to 1. */
export function nearness(left: CardBox, right: CardBox): number {
    const gap = right.x - (left.x + left.width);
    if (gap < -OVER) return 0;
    const away = Math.hypot(Math.max(0, gap - BESIDE), (right.y - left.y) * 0.6);
    return Math.max(0, Math.min(1, (FELT - away) / (FELT - TOUCH)));
}

const cardOf = (id: string): HTMLElement | null =>
    document.querySelector<HTMLElement>(`[data-canvas-node-root="${CSS.escape(id)}"]`)?.firstElementChild as HTMLElement | null;

const kindOf = (node: GraphNode): Kind | undefined =>
    useCoreRuntime.getState().binding?.session.kinds.get(String((node.data as Record<string, unknown>)[CORE_KIND_KEY]));

/** Whether what `from` gives reaches `to` already, by any way: a cable back would be a loop. */
function reaches(from: string, to: string, wires: readonly Connection[]): boolean {
    const seen = new Set([from]);
    for (const id of seen) {
        if (id === to) return true;
        for (const wire of wires) if (wire.sourceNodeId === id) seen.add(wire.targetNodeId);
    }
    return false;
}

/** The sockets that would join two cards, or none. `asked` by name, also two that are wired already: a second sound in a socket adds up with the first. */
export function joining(source: GraphNode, target: GraphNode, wires: readonly Connection[], asked = false): Lean['pairs'] {
    const cables = coreParts()?.cables;
    const [from, to] = [kindOf(source), kindOf(target)];
    if (!cables || !from || !to) return [];
    const speaking = (kind: Kind, side: 'in' | 'out', socket: string) => kind[side].some((port) => port.name === cables.portName(socket) && cables.speaks(port));
    const given = wires.some((wire) => wire.sourceNodeId === source.id && speaking(from, 'out', wire.sourcePortId));
    const fed = wires.some((wire) => wire.targetNodeId === target.id && speaking(to, 'in', wire.targetPortId));
    if (!asked && given && fed) return [];
    if (wires.some((wire) => wire.sourceNodeId === source.id && wire.targetNodeId === target.id) || reaches(target.id, source.id, wires)) return [];
    const taken = new Set(wires.filter((wire) => wire.targetNodeId === target.id).map((wire) => wire.targetPortId));
    return cables.joinOf(from, to, (input) => !taken.has(input) || (asked && speaking(to, 'in', input))).flatMap(([output, input]) => {
        const socket = source.ports.find((port) => port.direction === 'output' && cables.portName(port.id) === output);
        return socket ? [[socket.id, input] as const] : [];
    });
}

/** What the card in the hand leans to now. */
function lookAround(id: string): Lean | null {
    const graph = useGraphStore.getState();
    const held = graph.nodes.get(id);
    const card = cardOf(id);
    if (!held || !card) return null;
    const level = useCanvasNavigationStore.getState().currentViewNodeId;
    const box = { ...held.position, width: card.offsetWidth };
    let best: Lean | null = null;
    let wires: Connection[] | null = null;
    for (const other of graph.getNodesAtLevel(level)) {
        // Far off by its place alone, before anything is measured.
        if (other.id === id || Math.abs(other.position.y - box.y) > FELT / 0.6 || Math.abs(other.position.x - box.x) > 1200) continue;
        const width = cardOf(other.id)?.offsetWidth;
        if (!width) continue;
        const there = { ...other.position, width };
        for (const [source, target, near] of [[held, other, nearness(box, there)], [other, held, nearness(there, box)]] as const) {
            if (near <= (best?.near ?? 0)) continue;
            wires ??= graph.getConnectionsAtLevel(level);
            const pairs = joining(source, target, wires);
            if (pairs.length) best = { source: source.id, target: target.id, pairs, near };
        }
    }
    return best;
}

const upright = new Spring(0, {
    response: 0.45,
    damping: 0.45,
    rest: 0.01,
    onFrame: (near) => {
        const { lean } = useLean.getState();
        if (lean?.over) useLean.setState({ lean: { ...lean, near } });
    },
    onRest: () => { if (useLean.getState().lean?.over) useLean.setState({ lean: null }); },
});

function letGo(join: boolean): void {
    clearTimeout(rests);
    const into = letGoIntoCable(join);
    const { lean } = useLean.getState();
    if (!lean || lean.over) return;
    const joined = join && !into && lean.near >= 1;
    if (joined) {
        const graph = useGraphStore.getState();
        for (const [output, input] of lean.pairs) graph.addConnection(lean.source, output, lean.target, input);
    }
    useLean.setState({ lean: { ...lean, over: true, pairs: joined ? [] : lean.pairs } });
    upright.jump(lean.near);
    upright.to(0);
}

/** A hand that rests says nothing more: what was only now shaken loose is looked at again after this many milliseconds. */
const RESTS = 100;
let rests: ReturnType<typeof setTimeout> | undefined;

/** The card in the hand is here now: what it goes into, or leans to. */
function follow(id: string): void {
    clearTimeout(rests);
    // One that goes into a cable leans to no card.
    const goes = carriedTo(id);
    if (!goes) rests = setTimeout(() => follow(id), RESTS);
    const had = useIntoCable.getState().into;
    const into = goes?.into ?? null;
    if (into?.cable !== had?.cable || into?.card !== had?.card) useIntoCable.setState({ into });
    const lean = goes && !into ? lookAround(id) : null;
    const was = useLean.getState().lean;
    if (lean) upright.stop();
    if (lean || (was && !was.over)) useLean.setState({ lean });
}

/** Follow every card that is carried, until the canvas goes. */
export function leanWhileCarried(): () => void {
    const offs = [
        useGraphStore.subscribe((now, before) => {
            if (now.nodes === before.nodes || !useCanvasStore.getState().isDragging || now.selectedNodeIds.size !== 1) return;
            const [id] = now.selectedNodeIds;
            if (now.nodes.get(id!)?.position !== before.nodes.get(id!)?.position) follow(id!);
        }),
        // The drag says it is over before it closes its step of undo, so the cables belong to that step.
        useCanvasStore.subscribe((now, before) => { if (before.isDragging && !now.isDragging) letGo(true); }),
    ];
    // The window lost is not a hand that let go. A focus that only moves within it is heard here too.
    const lost = ({ target }: Event) => { if (!(target instanceof Element)) letGo(false); };
    window.addEventListener('blur', lost, true);
    return () => {
        for (const off of offs) off();
        window.removeEventListener('blur', lost, true);
        clearTimeout(rests);
        upright.stop();
        useLean.setState({ lean: null });
    };
}

/** Lean the two cards to each other, on screen only. Returns the way back. */
export function tilt({ source, target, near }: Lean): () => void {
    const cards = [[cardOf(source), 1], [cardOf(target), -1]] as const;
    for (const [card, way] of cards) {
        card?.style.setProperty('translate', `${(way * near * 5).toFixed(2)}px 0`);
        card?.style.setProperty('rotate', `${(way * near * 1.4).toFixed(3)}deg`);
    }
    return () => {
        for (const [card] of cards) {
            card?.style.removeProperty('translate');
            card?.style.removeProperty('rotate');
        }
    };
}
