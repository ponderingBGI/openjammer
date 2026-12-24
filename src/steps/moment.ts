/**
 * One moment of the project, small enough to look at: its cards where they
 * stood with their cables, and its tracks with their clips.
 */

import { MARGIN, miniature, type Miniature } from '../components/Canvas/miniature';
import { emptyOverlay, projectGraph } from '../core/projection';
import { unquoteText, type CoreNode, type Kind } from '../core/protocol';
import { nodeName } from '../engine/registry';
import type { State } from './state';

/** The output a cable comes from and the input it leads to, on the cards it is seen between. */
export interface CableEnds { from: string; to: string }
export interface MomentClip { id: string; name: string; from: number; to: number }
export interface MomentTrack { id: string; name: string; clips: MomentClip[] }
export interface Moment {
    /** Null for an empty canvas. */
    canvas: Miniature | null;
    /** As high as what is on it, at most as asked. */
    height: number;
    names: ReadonlyMap<string, string>;
    /** The two ends of each drawn cable, by its id. */
    cables: ReadonlyMap<string, CableEnds>;
    tracks: MomentTrack[];
}

const number = (node: CoreNode, port: string) => Number(node.sets.get(port) ?? 0) || 0;
/** A clip that does not say how long it is: the engine plays so many ticks of it. */
const UNSAID = 3840;
const endOf = (clip: CoreNode) => number(clip, 'at') + (clip.sets.has('len') ? number(clip, 'len') : UNSAID);
const text = (node: CoreNode | undefined, port: string) => {
    const value = node?.sets.get(port);
    return value === undefined ? '' : unquoteText(value);
};

const graphOf = (state: State, kinds: ReadonlyMap<string, Kind>) => projectGraph({ kinds, patch: state.patch, layout: state.layout, song: state.song }, emptyOverlay());

type Graph = ReturnType<typeof graphOf>;
const endsOf = (graph: Graph): Map<string, CableEnds> => new Map([...graph.connections.values()].map((cable) => [cable.id, {
    from: `${cable.sourceNodeId}.${cable.sourcePortId}`,
    to: `${cable.targetNodeId}.${cable.targetPortId}`,
}]));

/** The cables a person sees in a state, each by its id: past what stands behind the cards. */
export const cablesOf = (state: State, kinds: ReadonlyMap<string, Kind>): Map<string, CableEnds> => endsOf(graphOf(state, kinds));

/** A canvas lower than this is no place to press on anything. */
const LOWEST = 90;

export function momentOf(state: State, kinds: ReadonlyMap<string, Kind>, size: { width: number; height: number }): Moment {
    const graph = graphOf(state, kinds);
    const nodes = [...graph.nodes.values()];
    const { nodes: song } = state.song;
    const clips = [...song].filter(([, node]) => node.kind === 'clip');
    const end = Math.max(1, ...clips.map(([, clip]) => endOf(clip)));
    const tracks = [...song].filter(([, node]) => node.kind === 'track')
        .sort(([, a], [, b]) => number(a, 'order') - number(b, 'order'))
        .map(([id, track]): MomentTrack => ({
            id,
            name: text(track, 'name') || (graph.nodes.has(id) ? nodeName(graph.nodes.get(id)!) : 'Track'),
            clips: clips.filter(([, clip]) => text(clip, 'track') === id).map(([clip, node]) => ({
                id: clip,
                name: text(node, 'name') || text(song.get(text(node, 'source')), 'name') || 'Clip',
                from: number(node, 'at') / end,
                to: endOf(node) / end,
            })),
        }));
    const cables = [...graph.connections.values()];
    const whole = miniature(nodes, cables, size);
    const rows = whole?.cards.map((card) => [card.y, card.y + card.height] as const) ?? [];
    const height = Math.min(size.height, Math.max(LOWEST, Math.max(...rows.map(([, low]) => low)) - Math.min(...rows.map(([top]) => top)) + 2 * MARGIN));
    return {
        canvas: whole && miniature(nodes, cables, { width: size.width, height }),
        height: whole ? height : LOWEST,
        names: new Map(nodes.map((node) => [node.id, nodeName(node)])),
        cables: endsOf(graph),
        tracks,
    };
}
