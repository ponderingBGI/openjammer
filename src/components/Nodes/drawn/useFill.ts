import { useRef, useState } from 'react';
import type { HeardWhat } from '../../../core/CoreSession';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { useHeard } from '../../../core/useHeard';

/** Held longer than this, a pad takes what sounds while it is held, in milliseconds. */
export const HELD = 280;
/** A peak of 255, rounded up: the tail of a sound that fades is no more, and nobody played it (`QUIET` in `past.rs`). */
const QUIET = 1;

/** An empty pad as it is filled: pressed or held by a finger, or its sound on the way. */
export function useFill(speaker: string | null, onKeep: (what: HeardWhat) => Promise<boolean>, onAsk: () => void, waits: boolean) {
    const heard = useHeard(speaker);
    const session = useCoreRuntime((state) => state.binding?.session);
    const finger = useRef<{ pointer: number; at: number; from: Promise<number | null> } | null>(null);
    const [filling, setFilling] = useState<{ since: number; until: number | null } | null>(null);
    /** The frame that is made now: asked for, as the last answer is up to half a second old. */
    const frame = async () => (session && speaker ? (await session.past(speaker, heard.to))?.to ?? null : null);
    const press = (pointer: number) => {
        if (filling) return;
        finger.current = { pointer, at: performance.now(), from: frame() };
        setFilling({ since: heard.frameAt(performance.now()), until: null });
    };
    const fill = async (from: number | null) => {
        const since = from !== null && session && speaker ? await session.past(speaker, from) : null;
        // Held while nothing sounded, it was only a slow press.
        const live = since && since.to > from! && since.peaks.some((peak) => peak > QUIET);
        const kept = speaker !== null && await onKeep(live ? { from: from!, to: since.to } : 'phrase');
        // With nothing to take it asks once, however often it is pressed; one that has its sound asks for none.
        if (kept ? waits : !waits && !live && !heard.phrase) onAsk();
    };
    const release = (pointer: number, meant: boolean) => {
        const by = finger.current;
        if (by?.pointer !== pointer) return;
        finger.current = null;
        if (!meant) return setFilling(null);
        const held = performance.now() - by.at > HELD;
        setFilling((was) => (held && was ? { ...was, until: heard.frameAt(performance.now()) } : { since: 0, until: 0 }));
        void (async () => fill(held ? await by.from : null))().finally(() => setFilling(null));
    };
    /** Pressed by a key. */
    const take = () => {
        if (filling) return;
        setFilling({ since: 0, until: 0 });
        void fill(null).finally(() => setFilling(null));
    };
    return { heard, filling, press, release, take, ask: onAsk };
}
