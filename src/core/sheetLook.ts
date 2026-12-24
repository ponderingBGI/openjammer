/**
 * What a project looks like that is not open: its cards and cables, and the
 * clips of its song, read from what is kept of it. Nothing of it plays, and
 * nothing in it changes.
 */

import { useCoreRuntime } from './coreRuntime';
import { inDesktopCore, inWebCore } from './coreSwitch';
import { arrangementFromSong } from './coreSong';
import { lookAtDesktopProject, lookAtDesktopStarter } from './desktopBridge';
import { docFromLines, type CoreDoc, type Kind } from './protocol';
import { CORE_KIND_KEY } from './nodeKeys';
import { emptyOverlay, projectGraph, restingSize } from './projection';
import { useWebProject } from './web/webProjectStore';
import { nodeName } from '../engine/registry';
import type { Arrangement } from '../song/types';

/** A project as it is kept: its patch, where the cards stand, and the song beside them. */
export interface KeptSong {
    patch: CoreDoc;
    layout: CoreDoc;
    song?: CoreDoc;
}

/** The same as the text of its files. */
export interface KeptFiles {
    patch: string;
    layout: string;
    song?: string;
}

export function keptIn({ patch, layout, song }: KeptFiles): KeptSong {
    const doc = (text: string) => docFromLines(text.split('\n'));
    return { patch: doc(patch), layout: doc(layout), ...(song ? { song: doc(song) } : {}) };
}

/** A card where it stands, as large as it is at rest. */
export interface CardLook { id: string; name: string; kind: Kind | undefined; x: number; y: number; width: number; height: number }

export interface SongLook {
    cards: CardLook[];
    cables: { id: string; from: string; to: string; sound: boolean }[];
    /** Null where nothing was ever put in the timeline. */
    song: Arrangement | null;
}

export function lookOf({ patch, layout, song }: KeptSong, kinds: ReadonlyMap<string, Kind>): SongLook {
    const model = { kinds, patch, layout, ...(song ? { song } : {}) };
    const { nodes, connections } = projectGraph(model, emptyOverlay());
    const cards = [...nodes.values()].filter((node) => !node.parentId).map((node): CardLook => {
        const kind = (node.data as Record<string, unknown>)[CORE_KIND_KEY] as string;
        return { id: node.id, name: nodeName(node), kind: kinds.get(kind), ...node.position, ...restingSize(model, kind, node.id) };
    });
    return {
        cards,
        cables: [...connections.values()].map(({ id, sourceNodeId, targetNodeId, type }) => ({ id, from: sourceNodeId, to: targetNodeId, sound: type === 'audio' })),
        song: song?.nodes.size ? arrangementFromSong(song, { patch }) : null,
    };
}

/** Which project: one of those kept here, or an example to begin from. */
export type LookedAt = { project: string } | { example: string };

async function keptOf(at: LookedAt): Promise<KeptSong | null> {
    if (inDesktopCore()) {
        const files = await ('project' in at ? lookAtDesktopProject(at.project) : lookAtDesktopStarter(at.example));
        return keptIn(files);
    }
    const actions = inWebCore() ? useWebProject.getState().actions : null;
    if (!actions) return null;
    return 'project' in at ? actions.look(at.project) : keptIn(await actions.lookAtExample(at.example));
}

const looks = new Map<string, Promise<SongLook | null>>();
/** The project that was open when they were read. */
let readFrom: string | undefined;

/** One is read once: while this project is open nothing here changes another. Null when nothing can be read of it. */
export function lookAt(at: LookedAt): Promise<SongLook | null> {
    const open = useCoreRuntime.getState().engine?.patch;
    // The desktop app goes from song to song in one page: the one left has changed since.
    if (open !== readFrom) looks.clear();
    readFrom = open;
    const key = 'project' in at ? `project ${at.project}` : `example ${at.example}`;
    let look = looks.get(key);
    if (!look) {
        look = keptOf(at)
            .then((kept) => {
                const kinds = useCoreRuntime.getState().binding?.session.kinds;
                return kept && kinds ? lookOf(kept, kinds) : null;
            })
            .catch((error: unknown) => {
                console.warn('[core] a project could not be drawn:', error);
                return null;
            });
        looks.set(key, look);
        // One that could not be read is asked again the next time.
        void look.then((read) => { if (!read) looks.delete(key); });
    }
    return look;
}
