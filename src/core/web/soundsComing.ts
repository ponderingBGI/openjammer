/**
 * The sounds of shipped instruments the engine in this page does not have
 * yet, for the cards to say so. Set by the engine in the page (`webCore.ts`); empty with an engine
 * on the computer, which has its sounds beside it. No imports beyond the
 * store, as `webProjectStore.ts`.
 */

import { create } from 'zustand';

/** `loading`: on its way. `failed`: it could not be fetched, and is tried again. */
export type SoundComing = 'loading' | 'failed';

interface SoundsComing {
    /** By hash: every shipped sound the engine was not given yet, whether the patch wants it or not. */
    coming: Readonly<Record<string, SoundComing>>;
    /** The hashes each shipped instrument plays, by the id of its kind. */
    ofKind: Readonly<Record<string, readonly string[]>>;
}

export const useSoundsComing = create<SoundsComing>(() => ({ coming: {}, ofKind: {} }));

/** Say how a sound is on its way, or null once the engine has it. */
export function soundIs(hash: string, now: SoundComing | null): void {
    const { [hash]: was, ...others } = useSoundsComing.getState().coming;
    if ((was ?? null) !== now) useSoundsComing.setState({ coming: now ? { ...others, [hash]: now } : others });
}

/** What a node waits for, by its kind and the hashes its own inputs name: `failed` when one of them could not be fetched, null when it has them all. */
export function soundComing({ coming, ofKind }: SoundsComing, kind: string, own: readonly string[] = []): SoundComing | null {
    const waits = [...(ofKind[kind] ?? []), ...own].map((hash) => coming[hash]);
    return waits.includes('failed') ? 'failed' : waits.includes('loading') ? 'loading' : null;
}

/** Do something once the sounds of a kind are here, at once where they are, and not at all when they cannot be fetched. Returns what calls it off. */
export function onceHere(kind: string, then: () => void): () => void {
    if (!soundComing(useSoundsComing.getState(), kind)) {
        then();
        return () => {};
    }
    const off = useSoundsComing.subscribe((state) => {
        const now = soundComing(state, kind);
        if (now === 'loading') return;
        off();
        if (!now) then();
    });
    return off;
}
