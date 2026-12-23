/**
 * Steps of undo from before the song began. The first Play makes a song under
 * the hand, and puts its track between the keys and what they play: no step of
 * its own, so the steps before it stay the player's last. They are about the
 * patch as it was without that track. One is therefore checked against the
 * patch without it (`withoutSong`), and moved there, and the track is put in
 * again around what is left, as one edit of only what differs
 * (`stepUnderSong`): the transport stays the same node, and plays on.
 */

import type { Arrangement } from '../song/types';
import { TRACK_KIND } from './backstage';
import { songId, type SongNames } from './coreSongNotes';
import { begunTracks, playedInstrument, songOps, takenOutLines, trackPatchLines } from './coreSong';
import { patchAfter } from './joins';
import { playedBy, wiresOut } from './passes';
import { isOpLine, splitRef, type CoreDoc, type Kind } from './protocol';

interface Docs {
    patch: CoreDoc;
    layout: CoreDoc;
    kinds: ReadonlyMap<string, Kind>;
}

/** The begun tracks that are still both in the song and in the patch. */
const begunIn = (patch: CoreDoc, arr: Arrangement, names: SongNames): string[] =>
    arr.tracks.map((track) => songId(track.id ?? track.ref, names)).filter((id) => begunTracks.has(id) && patch.nodes.get(id)?.kind === TRACK_KIND);

/** The patch as if the song `arr` had not begun, or null when it did not begin here. */
export function withoutSong({ patch, layout }: Docs, arr: Arrangement, names: SongNames): CoreDoc | null {
    const begun = begunIn(patch, arr, names);
    return begun.length ? patchAfter(patch, takenOutLines(patch, layout, begun)) : null;
}

const besideThePatch = (line: string): boolean => /^(layout|song|inside) /.test(line);

/** Whether a step's lines can be moved under the song: not a group made or taken apart, which is the engine's to do. */
export const movesUnderSong = (lines: readonly string[]): boolean => lines.every((line) => besideThePatch(line) || isOpLine(line));

/** The lines that move `step` under the song, and the patch it leaves there. */
export function stepUnderSong(docs: Docs, step: readonly string[], arr: Arrangement, names: SongNames): { lines: string[]; left: CoreDoc } {
    const { patch, kinds } = docs;
    const under = withoutSong(docs, arr, names) ?? patch;
    const left = patchAfter(under, step.filter((line) => !besideThePatch(line)));
    const out = wiresOut(left);
    const begun = begunIn(patch, arr, names);
    const nodeOf = (track: Arrangement['tracks'][number]) => songId(track.id ?? track.ref, names);
    const tracks = arr.tracks.filter((track) => begun.includes(nodeOf(track))).map((track) => {
        // The instrument it is of, unless the step gave the keys to another.
        const own = playedInstrument(left, track.ref, kinds);
        const played = own?.from ? own : playedInstrument(left, undefined, kinds) ?? own;
        // With nothing left to play it waits, as a track whose instrument is still to come.
        if (!played) return { ...track, voice: track.voice ?? 'none' };
        // All that the same keys play is one performance.
        const also = [...left.wires].flatMap(([to, from]) => {
            const [node, port] = splitRef(to);
            // What only hands the notes on is heard on what plays them.
            return from === played.from && port === 'notes' ? [playedBy(out, node)[0] ?? node] : [];
        });
        return { ...track, voice: undefined, ref: played.by, also };
    });
    const after = patchAfter(left, trackPatchLines({ ...arr, tracks }, left, new Set(), names, kinds).lines);
    // What was set on the song's nodes since (a track is armed), and wired to them (its recorder, the click), stays.
    for (const id of after.nodes.keys()) if (!left.nodes.has(id) && patch.nodes.get(id)?.kind === after.nodes.get(id)!.kind) after.nodes.set(id, patch.nodes.get(id)!);
    for (const [to, from] of patch.wires) {
        const ends = [to, from].map((ref) => splitRef(ref)[0]);
        if (!under.wires.has(to) && !after.wires.has(to) && ends.every((id) => after.nodes.has(id))) after.wires.set(to, from);
    }
    return { lines: [...patchOps(patch, after), ...step.filter(besideThePatch)], left };
}

/** The ops that make one patch of another: nodes, then the wires that differ. */
function patchOps(from: CoreDoc, to: CoreDoc): string[] {
    const nodes = songOps(from, to);
    const bare = patchAfter(from, nodes);
    const apart = [...bare.wires].filter(([input, output]) => to.wires.get(input) !== output).map(([input]) => `unwire ${input}`);
    const joined = [...to.wires].filter(([input, output]) => bare.wires.get(input) !== output).map(([input, output]) => `wire ${output} -> ${input}`);
    return [...nodes, ...apart, ...joined];
}
