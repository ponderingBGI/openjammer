/**
 * What can be done to the chosen cards, once: a key, a tool of the ring, and
 * its name typed or said on the canvas all run the same.
 */

import { choseInSongLast } from '../../song/chosen';
import type { Position } from '../../engine/types';
import { announce } from '../../a11y/announce';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import type { Action } from '../../store/commandRegistry';
import { useGraphStore } from '../../store/graphStore';

const graph = () => useGraphStore.getState();
const cards = (count: number) => `${count} ${count === 1 ? 'node' : 'nodes'}`;
const wiresOfChosen = () => new Set([...graph().selectedNodeIds].flatMap((id) => graph().getConnectionsForNode(id).map((wire) => wire.id)));

let copied = false;

/** Take these cables out, as one thing to undo. */
export function unplugWires(wires: Iterable<string>): void {
    graph().beginGesture();
    try {
        for (const wire of wires) graph().removeConnection(wire);
    } finally {
        graph().endGesture();
    }
}

export const canvasVerbs = {
    // These two change nothing, so the history has nothing to read out: they say it themselves.
    copy(): void {
        const count = graph().selectedNodeIds.size;
        graph().copySelected();
        if (!count) return;
        copied = true;
        announce(`Copied ${cards(count)}`);
    },
    selectAll(): void {
        const ids = graph().getNodesAtLevel(useCanvasNavigationStore.getState().currentViewNodeId).map((node) => node.id);
        graph().selectNodes(ids);
        announce(`Selected all ${cards(ids.length)}`);
    },
    /** At a place on the canvas, or a step from the copy. */
    paste: (at?: Position): void => graph().pasteClipboard(at),
    duplicate: (): void => graph().duplicateSelected(),
    remove: (): void => graph().deleteSelected(),
    /** Every cable of the chosen cards, as one thing to undo. */
    unplug(): void {
        const wires = wiresOfChosen();
        if (wires.size) unplugWires(wires);
    },
};

/** A clip or notes chosen after the cards are what these words mean. */
const cardsMeant = () => graph().selectedNodeIds.size > 0 && !choseInSongLast();

/** The same by name. */
export function canvasActions(): Action[] {
    const chosen = (title: string, run: () => void, keywords: string[], enabled: () => boolean = () => graph().selectedNodeIds.size > 0): Action => ({ id: `canvas.${title.toLowerCase()}`, title, group: 'Canvas', keywords, targets: ['selection'], enabled, run });
    return [
        chosen('Copy', canvasVerbs.copy, []),
        chosen('Duplicate', canvasVerbs.duplicate, ['copy', 'twice', 'another'], cardsMeant),
        chosen('Remove', canvasVerbs.remove, ['delete', 'throw away'], cardsMeant),
        chosen('Unplug', canvasVerbs.unplug, ['disconnect', 'cables', 'wires'], () => wiresOfChosen().size > 0),
        { id: 'canvas.select-all', title: 'Select all', group: 'Canvas', keywords: ['everything'], targets: ['global'], run: canvasVerbs.selectAll },
        { id: PASTE, title: 'Paste', group: 'Canvas', targets: ['global'], surfaces: ['palette', 'menu'], enabled: () => copied, run: (ctx) => canvasVerbs.paste(ctx?.point) },
    ];
}

/** Offered before anything else once there is something to paste. */
export const PASTE = 'canvas.paste-here';
