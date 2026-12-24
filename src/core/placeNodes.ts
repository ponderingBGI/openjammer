/**
 * What was dropped or fetched, as nodes where it was wanted: under one another,
 * joined to what plays there, and chosen. Its place may be at a level of the
 * canvas the person has left by then: there they are put, and nothing moves.
 */

import { openAsk } from '../components/Ask/openAsk';
import type { Position } from '../engine/types';
import { useCanvasNavigationStore } from '../store/canvasNavigationStore';
import { useGraphStore } from '../store/graphStore';
import { cardsAt, placeInSight } from '../utils/canvasInSight';
import { freePlace, type CardSize } from '../utils/spawnPlacement';
import { stepBackForCards } from '../utils/stepBack';
import type { CoreGraphBinding } from './coreGraph';
import { parseLeadConnection } from './coreGroups';
import { wordsFor } from './dropPlugin';
import { patchAfter } from './joins';
import { goesOnAWire } from './kindActions';
import { joinLines } from './playsAtOnce';
import { addNodeLines, restingSize } from './projection';
import type { CoreDoc, Kind } from './protocol';

/** How far apart nodes made by one drop stand, top to top. */
export const STEP = 280;

/** Whether the canvas shows this level now. */
const isShown = (holder: string | null) => useCanvasNavigationStore.getState().currentViewNodeId === holder;

/** Choose what was just made, unless the canvas shows another level by now. */
export function choose(ids: readonly string[], holder: string | null) {
    if (!isShown(holder)) return;
    useGraphStore.setState({ selectedNodeIds: new Set(ids), selectedConnectionIds: new Set() });
}

/** The place itself while nothing stands there, else the nearest that is free: a card may have come in since the hand let go. */
export function freeNear(at: Position, size: CardSize, holder: string | null): Position {
    const under = freePlace(at, size, [...cardsAt(holder).values()]);
    return under.y === at.y ? at : placeInSight(size, holder, at);
}

export interface Wanted {
    kind: string;
    set?: string;
    byHand?: boolean;
    /** The input its sound goes into, where that is known; else it is joined to what plays there. */
    into?: string;
}

/** What to make at a level, once it is read: nodes, and what is set on one that is there. */
export type Making = (patch: CoreDoc) => { wanted: readonly Wanted[]; set?: { id: string; lines: string[] } };

/** Put nodes under one another on the canvas, joined to what plays there ({@link joinLines}), as one step of undo, and choose them. */
export async function placeNodes(binding: CoreGraphBinding, making: Making, label: string, at: Position, holder: string | null): Promise<{ ids: string[] } | { why: string }> {
    let ids: string[] = [];
    const result = await binding.applyEdit((model, claimed) => {
        const reserved = new Set(claimed);
        const { wanted, set: there } = making(model.patch);
        ids = there ? [holder ? `${holder}/${there.id}` : there.id] : [];
        let patch = model.patch;
        const sizes = wanted.map(({ kind }) => restingSize(model, kind));
        const from = sizes.length ? freeNear(at, { width: Math.max(...sizes.map(({ width }) => width)), height: (sizes.length - 1) * STEP + sizes.at(-1)!.height }, holder) : at;
        return [...there?.lines ?? [], ...wanted.flatMap(({ kind, set, byHand, into }, n) => {
            const { id, lines } = addNodeLines({ ...model, patch }, kind, { x: from.x, y: from.y + n * STEP }, new Map(), reserved);
            if (set) lines[0] += ` ${set}`;
            reserved.add(id);
            ids.push(holder ? `${holder}/${id}` : id);
            patch = patchAfter(patch, lines);
            const joined = into ? [`wire ${id}.audio -> ${into}`] : joinLines({ ...model, patch }, reserved, id, byHand);
            patch = patchAfter(patch, joined);
            return [...lines, ...joined];
        })];
    }, label, { holder });
    if (!result.ok) return { why: result.reasons[0] ?? 'the engine refused it' };
    choose(ids, holder);
    // They stand under one another: with the last, all are in sight.
    if (isShown(holder)) stepBackForCards([ids.at(-1)!]);
    return { ids };
}

/** The cable something was let go on, when a sound effect can go into it: not a lead of a group's panel, which is no wire of the patch. */
const soundWire = (wire: string | undefined) => (wire && !parseLeadConnection(wire) && useGraphStore.getState().connections.get(wire)?.type === 'audio' ? wire : null);

/** Choose the cable it will go into: it shows where, and takes the one that is picked among many. */
export function chooseWire(on: string | undefined, holder: string | null): void {
    if (soundWire(on) && isShown(holder)) useGraphStore.setState({ selectedNodeIds: new Set(), selectedConnectionIds: new Set([on!]) });
}

/** Where plugins were wanted: a place at a level, or there on a cable. */
interface Place {
    at: Position;
    holder: string | null;
    wire?: string;
    /** What the step of undo is called. */
    label: string;
}

/** Put a plugin that was installed where it was wanted; of many the person picks there. Answers why it is not there. */
export async function placePlugins(binding: CoreGraphBinding, kinds: readonly Kind[], { at, holder, wire: on, label }: Place): Promise<string | undefined> {
    const [kind, ...others] = kinds;
    if (!kind) return undefined;
    if (others.length) {
        if (!isShown(holder)) return undefined;
        chooseWire(on, holder);
        openAsk({ at, words: wordsFor(kinds) });
        return undefined;
    }
    const wire = soundWire(on);
    if (!wire || !goesOnAWire(kind)) {
        const made = await placeNodes(binding, () => ({ wanted: [{ kind: kind.id }] }), label, at, holder);
        return 'why' in made ? made.why : undefined;
    }
    const into = useGraphStore.getState().connections.get(wire)!.targetNodeId;
    const id = await binding.insertKind(kind.id, wire);
    if (id) choose([id], holder);
    if (id && isShown(holder)) stepBackForCards([id, into]);
    return undefined;
}
