/**
 * What the timeline works with and shows itself, so it is no card on the
 * canvas: the node each track plays through, whose face is its lane; the pan
 * and level a track's mix turns, whose face is its mixer strip; the metronome
 * and its count-in; the transport that only tracks and those listen to, whose
 * face is the transport pill; and what adds up two cables in one socket
 * (`joins.ts`). The patch is as it is; only the picture of it leaves them
 * out, and draws what goes through them as the one cable the hand made: keys
 * to instrument, instrument to speaker.
 *
 * A track of sound is an instrument of its own: it has a card, to be cabled
 * into effects. So has a track that plays nothing, to be wired to an instrument,
 * unless its mix leads nowhere either. What a microphone's track holds is that
 * microphone's, whose card is there already. An effect that tracks share is
 * seen, and the track it stands on is not, also while none sends it anything:
 * the `song` says which those are.
 */

import { jointsOf, wiresInto } from './joins';
import type { MicTrack } from './nodeKeys';
import { splitRef, type CoreDoc } from './protocol';

/** The kind a track of the song plays through. */
export const TRACK_KIND = 'timeline.track';
/** The kind that is a patch's clock of beats. */
export const TRANSPORT_KIND = 'ctl.transport';

export function backstage(patch: CoreDoc, layout?: CoreDoc, song?: CoreDoc, joints: ReadonlyMap<string, string> = jointsOf(patch)): Set<string> {
    const plays = new Set<string>();
    const sounds = new Set<string>();
    const readers = new Map<string, string[]>();
    for (const [to, from] of patch.wires) {
        const [source, port] = splitRef(from);
        const reads = readers.get(source);
        if (reads) reads.push(splitRef(to)[0]);
        else readers.set(source, [splitRef(to)[0]]);
        if (port === 'notes') plays.add(source);
        else if (port === 'audio') sounds.add(source);
    }
    /** Whether the track `id` has a mix that nothing hears: its instrument was undone, and its lane is all that is left. */
    const leadsNowhere = (id: string) => {
        const strips = (readers.get(id) ?? []).filter((reader) => isStrip(patch, reader));
        return strips.length > 0 && strips.every((strip) => (readers.get(strip) ?? []).every((reader) => strips.includes(reader)));
    };
    const hidden = new Set<string>(joints.keys());
    for (const [id, node] of patch.nodes) {
        if (node.kind === TRACK_KIND ? plays.has(id) || patch.wires.has(`${id}.sound`) || (!sounds.has(id) && leadsNowhere(id)) || isShared(song, id) : isStrip(patch, id)) hidden.add(id);
        if (node.kind === 'audio.click' && isMetronome(patch, id, readers)) for (const one of [id, ...(readers.get(id) ?? [])]) hidden.add(one);
    }
    const keepsTime = (reader: string) => hidden.has(reader) || (sounds.has(reader) && patch.nodes.get(reader)?.kind === TRACK_KIND);
    for (const [id, node] of patch.nodes) {
        if (node.kind !== TRANSPORT_KIND) continue;
        const reads = readers.get(id);
        // One the song made for itself, held until played, may have nobody that listens by a cable; one the person put there has a place in the `layout`.
        if (reads ? reads.every(keepsTime) : node.sets.get('autoplay') === '0' && !layout?.nodes.has(id)) hidden.add(id);
    }
    return hidden;
}

/** Whether the song says that `id` is a track whose effect others share. */
const isShared = (song: CoreDoc | undefined, id: string): boolean => Number(song?.nodes.get(id)?.sets.get('shared') ?? 0) >= 0.5;

/** Whether the click `id` is the song's metronome or its count-in: it keeps the transport's time, into an output of its own that the page mutes (`clickLines`). */
function isMetronome(patch: CoreDoc, id: string, readers?: ReadonlyMap<string, readonly string[]>): boolean {
    const level = patch.wires.get(`${id}.level`);
    if (patch.wires.has(`${id}.click`) || (level && !(level.endsWith('.counting') && patch.nodes.get(splitRef(level)[0])?.kind === TRANSPORT_KIND))) return false;
    const outIds = readers ? (readers.get(id) ?? []) : [...patch.wires].filter(([, from]) => splitRef(from)[0] === id).map(([to]) => splitRef(to)[0]);
    return outIds.length > 0 && outIds.every((outId) => {
        const out = patch.nodes.get(outId);
        return out?.kind === 'audio.out' && out.sets.has('mute');
    });
}

/** Whether `id` is a pan or a level that a track's mix turns. */
function isStrip(patch: CoreDoc, id: string): boolean {
    const kind = patch.nodes.get(id)?.kind;
    const turned = kind === 'audio.pan' ? patch.wires.get(`${id}.pan`) : kind === 'audio.gain' ? patch.wires.get(`${id}.gain`) : undefined;
    return turned !== undefined && patch.nodes.get(splitRef(turned)[0])?.kind === TRACK_KIND;
}

/** The levels a track's mix turns: what comes out of them is heard at the track's level. */
export const levelsOf = (patch: CoreDoc, track: string): string[] => [...patch.wires].flatMap(([to, from]) => {
    const [node, port] = splitRef(to);
    return from === `${track}.level` && port === 'gain' && patch.nodes.get(node)?.kind === 'audio.gain' ? [node] : [];
});

/** Whether `id` is a track other tracks go through: what comes into it has been through their mix, and maybe through effects behind it. A microphone's hears that alone. */
export function isGroupNode(patch: CoreDoc, id: string, joints: ReadonlyMap<string, string> = jointsOf(patch)): boolean {
    if (patch.nodes.get(id)?.kind !== TRACK_KIND) return false;
    const seen = new Set<string>();
    const mixed = (to: string): boolean => wiresInto(patch, to, joints).some(({ from }) => {
        const [node] = splitRef(from);
        if (isStrip(patch, node)) return true;
        if (seen.has(node) || patch.nodes.get(node)?.kind === TRACK_KIND) return false;
        seen.add(node);
        return mixed(`${node}.audio`);
    });
    return mixed(`${id}.sound`);
}

/** Whether the input `to` is where a group takes its tracks in. */
export function ledIntoGroup(patch: CoreDoc, to: string): boolean {
    const [node, port] = splitRef(to);
    return port === 'sound' && isGroupNode(patch, node);
}

/** Whether `id` is a track whose sounds are heard and that plays no instrument, nor a microphone's. */
export function isSoundTrack(patch: CoreDoc, id: string, readOutputs?: ReadonlySet<string>): boolean {
    if (patch.nodes.get(id)?.kind !== TRACK_KIND || patch.wires.has(`${id}.sound`)) return false;
    const from = readOutputs ?? new Set(patch.wires.values());
    return from.has(`${id}.audio`) && !from.has(`${id}.notes`);
}

/** The track that what the microphone `input` hears goes through, if there is one. */
export function trackHearing(patch: CoreDoc, input: string, joints?: ReadonlyMap<string, string>): MicTrack | null {
    for (const [to, from] of patch.wires) {
        const [id, port] = splitRef(to);
        const track = port === 'sound' && splitRef(from)[0] === input ? patch.nodes.get(id) : undefined;
        if (track?.kind === TRACK_KIND && !isGroupNode(patch, id, joints)) return { id, live: Number(track.sets.get('monitor') ?? 1) >= 0.5 };
    }
    return null;
}

/** A cable seen in place of what is hidden; `track` is the one it is played through. */
interface ThroughCable {
    id: string;
    from: string;
    to: string;
    track?: string;
}

/**
 * The cables seen in place of what is hidden, each known by the wire that
 * goes when it is pulled out: what plays into a track, to what the track
 * plays (to a second instrument, only that one lets go); a sound, to where it
 * comes out of the track's mix, and a microphone's, out of its track; and
 * each of those that add up in one input.
 */
export function throughCables(patch: CoreDoc, hidden: ReadonlySet<string>, joints: ReadonlyMap<string, string> = jointsOf(patch)): ThroughCable[] {
    const cables: ThroughCable[] = [];
    const drawn = new Set<string>();
    const groupCache = new Map<string, boolean>();
    const isGroup = (node: string): boolean => {
        let cached = groupCache.get(node);
        if (cached === undefined) {
            cached = isGroupNode(patch, node, joints);
            groupCache.set(node, cached);
        }
        return cached;
    };
    /** The cables to `to` that end in the input `at` backstage; `id` is the wire that lets go of one alone there. */
    const follow = (at: string, to: string, id: string, track?: string): void => {
        for (const wire of wiresInto(patch, at, joints)) {
            const [node, port] = splitRef(wire.from);
            const known = wire.to === at ? id : wire.to;
            if (!hidden.has(node)) cables.push({ id: known, from: wire.from, to, ...(track ? { track } : {}) });
            else if (isStrip(patch, node)) follow(`${node}.audio`, to, known, track);
            else if (port === 'audio' && isGroup(node)) follow(`${node}.sound`, to, `${node}.sound`, track);
            else if (port === 'audio') follow(`${node}.sound`, to, known, node);
            else if (port === 'notes' && !drawn.has(node)) {
                drawn.add(node);
                follow(`${node}.input`, to, `${node}.input`, node);
            } else if (port === 'notes') {
                const [first] = wiresInto(patch, `${node}.input`, joints);
                if (first && !hidden.has(splitRef(first.from)[0])) cables.push({ id: known, from: first.from, to, track: node });
            }
        }
    };
    for (const [to, by] of patch.wires) if (hidden.has(splitRef(by)[0]) && !hidden.has(splitRef(to)[0])) follow(to, to, to);
    return cables;
}

/** Every cable as the canvas shows it, by its id: the input its wire ends in, which is backstage where something stands between the two ends. */
export function seenCables(patch: CoreDoc): Map<string, { from: string; to: string }> {
    const hidden = backstage(patch);
    const seen = new Map([...patch.wires].map(([to, from]) => [to, { from, to }]));
    for (const { id, from, to } of throughCables(patch, hidden)) seen.set(id, { from, to });
    return seen;
}

/** Where a cable dropped on the input `to` goes: a track that plays that input takes what is played into it. */
export function throughTrack(patch: CoreDoc, to: string): string {
    const by = patch.wires.get(to);
    if (!by) return to;
    const [track, port] = splitRef(by);
    return port === 'notes' && patch.nodes.get(track)?.kind === TRACK_KIND ? `${track}.input` : to;
}

/** Where a cable drawn from the output `from` starts: a sound that goes through a track, or a track's mix, is taken after it. */
export function afterStrip(patch: CoreDoc, from: string): string {
    for (const [to, by] of patch.wires) {
        const [node, port] = splitRef(to);
        if (by === from && (port === 'audio' ? isStrip(patch, node) : port === 'sound' && patch.nodes.get(node)?.kind === TRACK_KIND && !isGroupNode(patch, node))) return afterStrip(patch, `${node}.audio`);
    }
    return from;
}
