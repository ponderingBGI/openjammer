/**
 * The sources of live video on the engine's computer: webcams, and the
 * programs that send their picture. Read once a card asks, and followed from
 * then on as the engine says they changed.
 */

import { useEffect } from 'react';
import { create } from 'zustand';
import type { CoreSession } from './CoreSession';
import { useCoreRuntime } from './coreRuntime';

interface CoreVideosState {
    names: readonly string[];
    /** Why nobody can look, in the engine's words. */
    away: string | null;
}

const EMPTY: CoreVideosState = { names: [], away: null };

const useVideos = create<CoreVideosState>(() => EMPTY);

/** Read the sources, and again whenever they change. Returns the function that stops. */
export function followVideos(session: Pick<CoreSession, 'videos' | 'on'>): () => void {
    let ended = false;
    const read = async () => {
        const said = await session.videos().catch(() => null);
        if (said && !ended) useVideos.setState(said);
    };
    const offs = [session.on('loaded', () => void read()), session.on('videosChanged', () => void read())];
    void read();
    return () => {
        ended = true;
        for (const off of offs) off();
    };
}

/** The sources, for a card that offers them. */
export function useCoreVideos(): CoreVideosState {
    const session = useCoreRuntime((state) => state.binding?.session);
    useEffect(() => (session ? followVideos(session) : undefined), [session]);
    return useVideos();
}

/** What an empty `from` takes: the first camera that is here. */
export const FIRST_CAMERA = '';

/** What the picker offers: any camera, every source, and the chosen one when it is away. */
export function videoItems(names: readonly string[], from: string): { id: string; label: string }[] {
    const items = [{ id: FIRST_CAMERA, label: 'Any camera' }, ...names.map((name) => ({ id: name, label: name }))];
    if (from && !names.includes(from)) items.push({ id: from, label: from });
    return items;
}
