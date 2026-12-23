/**
 * What the timeline works with and shows itself, so it is no card on the
 * canvas: the node each track plays through, whose face is its lane; the pan
 * and level a track's mix turns, whose face is its mixer strip; the output
 * that only the sounds on a track go to; and the
 * transport that only tracks listen to, whose face is the transport pill. The
 * patch is as it is; only the picture of it leaves them out, and draws what
 * goes through them as the one cable the hand made: keys to instrument,
 * instrument to speaker.
 *
 * A track that plays nothing has its card, to be wired to an instrument.
 */

import { splitRef, type CoreDoc } from './protocol';

/** The kind a track of the song plays through. */
export const TRACK_KIND = 'timeline.track';
/** The kind that is a patch's clock of beats. */
export const TRANSPORT_KIND = 'ctl.transport';

export function backstage(patch: CoreDoc): Set<string> {
    const plays = new Set<string>();
    const readers = new Map<string, string[]>();
    for (const [to, from] of patch.wires) {
        const [source, port] = splitRef(from);
        const reads = readers.get(source);
        if (reads) reads.push(splitRef(to)[0]);
        else readers.set(source, [splitRef(to)[0]]);
        if (port === 'notes' || port === 'audio') plays.add(source);
    }
    const hidden = new Set<string>();
    for (const [id, node] of patch.nodes) {
        if (node.kind === TRACK_KIND ? plays.has(id) : isStrip(patch, id) || isSoundOut(patch, id)) hidden.add(id);
    }
    if (!hidden.size) return hidden;
    for (const [id, node] of patch.nodes) {
        if (node.kind !== TRANSPORT_KIND) continue;
        const reads = readers.get(id);
        if (reads?.every((reader) => hidden.has(reader))) hidden.add(id);
    }
    return hidden;
}

/** Whether `id` is a pan or a level that a track's mix turns. */
function isStrip(patch: CoreDoc, id: string): boolean {
    const kind = patch.nodes.get(id)?.kind;
    const turned = kind === 'audio.pan' ? patch.wires.get(`${id}.pan`) : kind === 'audio.gain' ? patch.wires.get(`${id}.gain`) : undefined;
    return turned !== undefined && patch.nodes.get(splitRef(turned)[0])?.kind === TRACK_KIND;
}

/** Whether `id` is the output that only the sounds on a track go to (on `track`, when it is named), at that track's level. */
export function isSoundOut(patch: CoreDoc, id: string, track?: string): boolean {
    if (patch.nodes.get(id)?.kind !== 'audio.out') return false;
    let from = patch.wires.get(`${id}.audio`);
    while (from && isStrip(patch, splitRef(from)[0])) from = patch.wires.get(`${splitRef(from)[0]}.audio`);
    if (!from) return false;
    const [node, port] = splitRef(from);
    return port === 'audio' && patch.nodes.get(node)?.kind === TRACK_KIND
        && (track === undefined || track === node)
        && patch.wires.get(`${id}.volume`) === `${node}.gain`
        // Nothing else is heard there.
        && [...patch.wires.keys()].every((to) => !to.startsWith(`${id}.`) || ['audio', 'volume', 'mute'].includes(to.slice(id.length + 1)));
}

/** The strips the sound of `id` goes into first: with it gone they carry nothing. */
export function stripsAfter(patch: CoreDoc, id: string): string[] {
    const strips: string[] = [];
    for (const [to, by] of patch.wires) {
        const [node, port] = splitRef(to);
        if (port === 'audio' && splitRef(by)[0] === id && isStrip(patch, node)) strips.push(node);
    }
    return strips;
}

/** A cable seen in place of what is hidden; `track` is the one it is played through. */
export interface ThroughCable {
    id: string;
    from: string;
    to: string;
    track?: string;
}

/**
 * The cables seen in place of what is hidden, each known by the wire that
 * goes when it is pulled out: what plays into a track, to what the track
 * plays (to a second instrument, only that one lets go); and a sound, to where it comes out of the track's mix.
 */
export function throughCables(patch: CoreDoc, hidden: ReadonlySet<string>): ThroughCable[] {
    const cables: ThroughCable[] = [];
    const drawn = new Set<string>();
    for (const [to, by] of patch.wires) {
        const [node, port] = splitRef(by);
        if (!hidden.has(node) || hidden.has(splitRef(to)[0])) continue;
        if (isStrip(patch, node)) {
            let from = patch.wires.get(`${node}.audio`);
            while (from && isStrip(patch, splitRef(from)[0])) from = patch.wires.get(`${splitRef(from)[0]}.audio`);
            if (from && !hidden.has(splitRef(from)[0])) cables.push({ id: to, from, to });
        } else if (port === 'notes') {
            const from = patch.wires.get(`${node}.input`);
            if (from && !hidden.has(splitRef(from)[0])) {
                cables.push({ id: drawn.has(node) ? to : `${node}.input`, from, to, track: node });
                drawn.add(node);
            }
        }
    }
    return cables;
}

/** Where a cable dropped on the input `to` goes: a track that plays that input takes what is played into it. */
export function throughTrack(patch: CoreDoc, to: string): string {
    const by = patch.wires.get(to);
    if (!by) return to;
    const [track, port] = splitRef(by);
    return port === 'notes' && patch.nodes.get(track)?.kind === TRACK_KIND ? `${track}.input` : to;
}

/** Where a cable drawn from the output `from` starts: a sound that goes through a track's mix is taken after it. */
export function afterStrip(patch: CoreDoc, from: string): string {
    for (const [to, by] of patch.wires) {
        const [node, port] = splitRef(to);
        if (by === from && port === 'audio' && isStrip(patch, node)) return afterStrip(patch, `${node}.audio`);
    }
    return from;
}
