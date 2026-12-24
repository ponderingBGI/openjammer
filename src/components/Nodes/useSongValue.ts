/**
 * Where the song has a dial: the value of the line of automation that moves it, at the
 * playhead, or of the hand that holds it. A card draws again only while a line moves one of its dials.
 */

import { useCallback, useSyncExternalStore } from 'react';
import { subscribeTrackParams } from '../../song/automation';
import { handInSong, refsMoved, subscribePassing, valueInSong } from '../../song/turns';
import { useArrangementStore } from '../../store/arrangementStore';
import { registerTimelineFrameWriter } from '../Arrangement/sharedAnimationFrame';

const watching = new Map<string, Set<() => void>>();
/** What each was last drawn at: between two frames it is the same for whoever asks. */
const values = new Map<string, number | undefined>();
let drawn: ReadonlySet<string> = new Set();
let stopFrames: (() => void) | null = null;
let stop: (() => void) | null = null;

function measure(ref: string): number | undefined {
    const value = valueInSong(ref);
    // As fine as a dial shows it: a slow line does not draw a card sixty times a second.
    // A hand turns on from here, so what it holds is exact.
    const now = value === undefined ? undefined : handInSong(ref) ?? Number(value.toPrecision(4));
    values.set(ref, now);
    return now;
}

const tell = (refs: Iterable<string>) => {
    for (const ref of refs) {
        const those = watching.get(ref);
        const before = values.get(ref);
        if (those && measure(ref) !== before) for (const changed of [...those]) changed();
    }
};

/** The song, or where it is, changed. */
function look(): void {
    const moved = refsMoved();
    if (!moved.size && !drawn.size) return;
    const both = new Set([...drawn, ...moved]);
    drawn = moved;
    tell(both);
    const rolls = useArrangementStore.getState().isPlaying && [...moved].some((ref) => watching.has(ref));
    if (rolls) stopFrames ??= registerTimelineFrameWriter(() => tell(drawn));
    else rest();
}

function rest(): void {
    stopFrames?.();
    stopFrames = null;
}

function watch(ref: string, changed: () => void): () => void {
    const those = watching.get(ref) ?? new Set();
    watching.set(ref, those.add(changed));
    measure(ref);
    stop ??= [useArrangementStore.subscribe(look), subscribeTrackParams(look), subscribePassing(look)].reduce((a, b) => () => { a(); b(); });
    look();
    return () => {
        those.delete(changed);
        if (those.size) return;
        watching.delete(ref);
        values.delete(ref);
        if (watching.size) return;
        stop?.();
        stop = null;
        drawn = new Set();
        rest();
    };
}

/** What the song has the dial at `ref` (`node.port`, or a track's level or pan) at now, if it moves it. `null` asks for nothing. */
export function useSongValue(ref: string | null): number | undefined {
    const subscribe = useCallback((changed: () => void) => (ref === null ? () => {} : watch(ref, changed)), [ref]);
    const read = useCallback(() => (ref === null ? undefined : values.has(ref) ? values.get(ref) : measure(ref)), [ref]);
    return useSyncExternalStore(subscribe, read);
}
