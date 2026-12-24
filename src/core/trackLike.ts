/**
 * Another track like one of the song: for clips that are let go below them all,
 * or with the same clips, to give it another sound. Each sounds as the one its
 * clips come from: notes bring a copy of the instrument as it is set now, and
 * it is heard behind effects of its own like that one's, as loud and as far to a side.
 */

import { newTints } from '../components/Arrangement/trackTint';
import { copyOn } from '../song/ops';
import type { Arrangement, ArrangementTrack } from '../song/types';
import type { Verb } from '../song/verbs';
import { useArrangementStore } from '../store/arrangementStore';
import { laneRef, laneTarget } from './coreAutomation';
import { useCoreRuntime } from './coreRuntime';
import { songId } from './coreSongNotes';

/** What `track` plays its notes on, as the patch writes one. */
function voiceOf(song: Arrangement, track: ArrangementTrack): string | undefined {
    const node = useCoreRuntime.getState().binding?.session.patch.nodes.get(track.ref);
    const notes = track.clips.some((clip) => song.sources?.[clip.sourceId]?.kind === 'midi');
    return node && notes ? [node.kind, ...[...node.sets].map(([input, value]) => `${input}=${value}`)].join(' ') : undefined;
}

/** A new track beside each of `tracks`, in their order. */
export function tracksLike(song: Arrangement, tracks: readonly ArrangementTrack[], mintId: (prefix: string) => string): ArrangementTrack[] {
    const tints = newTints(song.tracks, tracks.length);
    return tracks.map((track, at) => {
        const id = mintId('track');
        const voice = voiceOf(song, track);
        return {
            id, ref: id, name: track.name, color: tints[at], clips: [], beside: track.id ?? track.ref,
            ...(voice === undefined ? {} : { voice }), ...(track.gainDb ? { gainDb: track.gainDb } : {}), ...(track.pan ? { pan: track.pan } : {}),
        };
    });
}

/** What another of `name` is called where all of `taken` are: "Piano 2", "Piano 3". */
function numbered(name: string, taken: ReadonlySet<string | undefined>): string {
    const base = name.replace(/ \d+$/, '');
    let number = 2;
    while (taken.has(`${base} ${number}`)) number += 1;
    return `${base} ${number}`;
}

/** Another of each track of the song that `cards` are of, right under it and with the same clips: one step of undo. Answers the new ones. */
export function doubleTracks(cards: readonly string[]): string[] {
    const { arrangement, apply, mintId } = useArrangementStore.getState();
    const tracks = (arrangement?.tracks ?? []).filter((track) => cards.includes(songId(track.id ?? track.ref)));
    if (!arrangement || !tracks.length) return [];
    const like = tracksLike(arrangement, tracks, mintId);
    const taken = new Set(arrangement.tracks.map((track) => track.name));
    apply(tracks.map((track, at): Verb => {
        const { id, ref, color, beside, voice } = like[at]!;
        const from = track.id ?? track.ref;
        // What turns the instrument turns the new one too: only its own level and side are drawn again.
        const automation = track.automation?.flatMap((lane) => {
            const target = laneTarget(lane);
            return target === 'gain' || target === 'pan' ? [{ ...lane, id: mintId('lane'), ref: laneRef(target, { id, ref }) }] : [];
        });
        const { also: _keys, automation: _lines, ...same } = track;
        const name = track.name && numbered(track.name, taken);
        taken.add(name);
        return {
            kind: 'addTrack', index: arrangement.tracks.indexOf(track) + at + 1,
            track: { ...same, id, ref, beside, ...(name ? { name } : {}), ...(color ? { color } : {}), ...(voice === undefined ? {} : { voice }), clips: track.clips.map((clip) => ({ ...copyOn(clip, from, id!), id: mintId('clip') })), ...(automation?.length ? { automation } : {}) },
        };
    }));
    return like.map((track) => track.id!);
}
