/**
 * Another track like one of the song: for clips that are let go below them all,
 * or with the same clips, to give it another sound. Each sounds as the one its
 * clips come from: notes bring a copy of the instrument as it is set now, and
 * it is heard behind effects of its own like that one's, as loud and as far to a side.
 */

import { newTints } from '../components/Arrangement/trackTint';
import { copyOn } from '../song/ops';
import type { Arrangement, ArrangementTrack, AutomationLane } from '../song/types';
import type { Verb } from '../song/verbs';
import { useArrangementStore } from '../store/arrangementStore';
import { laneRef, laneTarget } from './coreAutomation';
import { useCoreRuntime } from './coreRuntime';
import { calledLike } from './coreSong';
import { songId } from './coreSongNotes';

/** The curves of `track` for its copy: its own level and side, and the dials of what the copy has its own of, as `called` names them. */
function curvesLike(track: ArrangementTrack, copy: Pick<ArrangementTrack, 'id' | 'ref'>, called: Readonly<Record<string, string>>, mintId: (prefix: string) => string): AutomationLane[] {
    return (track.automation ?? []).flatMap((lane) => {
        const target = laneTarget(lane);
        if (target === 'gain' || target === 'pan') return [{ ...lane, id: mintId('lane'), ref: laneRef(target, copy) }];
        const node = Object.keys(called).find((id) => target?.startsWith(`${id}.`));
        // What the two are both heard through is turned once.
        return node === undefined ? [] : [{ ...lane, id: mintId('lane'), ref: `${called[node]}${target!.slice(node.length)}` }];
    });
}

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
    const session = useCoreRuntime.getState().binding?.session;
    // What is on its way for tracks made a moment ago has its names already.
    const ids = new Set(arrangement.tracks.flatMap((track) => Object.values(track.called ?? {})));
    apply(tracks.map((track, at): Verb => {
        const { id, ref, color, beside, voice } = like[at]!;
        const from = track.id ?? track.ref;
        const { also: _keys, automation: _lines, called: _names, ...same } = track;
        const name = track.name && numbered(track.name, taken);
        taken.add(name);
        const clips = track.clips.map((clip) => ({ ...copyOn(clip, from, id!), id: mintId('clip') }));
        // A curve names a dial before the edit that makes it: so what is made is called beforehand.
        const brought = new Map(track.clips.flatMap((clip, i) => (clip.through ?? []).map((effect, n) => [effect, clips[i]!.through![n]!] as const)));
        const called = session ? calledLike(session.patch, session.kinds, { track: songId(from), name: name ?? '', brought, coming: Object.values(track.called ?? {}), taken: ids, ...(voice === undefined ? {} : { like: track.ref }) }) : {};
        const automation = curvesLike(track, { id, ref }, called, mintId);
        return {
            kind: 'addTrack', index: arrangement.tracks.indexOf(track) + at + 1,
            track: { ...same, id, ref, beside, ...(name ? { name } : {}), ...(color ? { color } : {}), ...(voice === undefined ? {} : { voice }), clips, ...(automation.length ? { automation } : {}), ...(Object.keys(called).length ? { called } : {}) },
        };
    }));
    return like.map((track) => track.id!);
}
