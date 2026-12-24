/** The key a song is in, and which of its tracks have none: drums. */

import { InstrumentLoader } from '../../audio/instrumentCatalog';
import { PLAYED_BY_HAND } from '../../core/liveFaces';
import { CORE_KIND_KEY } from '../../core/nodeKeys';
import { findKey, readKey, type Key } from '../../music/key';
import type { Arrangement, ArrangementNote, ArrangementTrack } from '../../song/types';
import { useGraphStore } from '../../store/graphStore';
import { shouldAutoDetectDrums } from './geometry';

/** Whether a clip's rows are those of a kit: its instrument, its names and its notes tell. */
export function playsDrums(arrangement: Arrangement, track: ArrangementTrack, notes: readonly ArrangementNote[]): boolean {
    const card = useGraphStore.getState().nodes.get(track.ref);
    if (PLAYED_BY_HAND.has(String(card?.data[CORE_KIND_KEY]))) return true;
    const instrument = arrangement.graph.nodes.find((node) => node.ref === track.ref)?.data?.instrumentId;
    const instrumentId = typeof instrument === 'string' ? instrument : undefined;
    return shouldAutoDetectDrums(notes, {
        instrumentIsPercussion: instrumentId !== undefined && InstrumentLoader.getDefinition(instrumentId)?.category === 'percussion',
        trackName: track.name,
        instrumentId,
        ppq: arrangement.ppq,
    });
}

let found: { sources: Arrangement['sources']; key: Key | null } | null = null;

/** The key the song is set to, else the one its notes are in. `null` while there are too few of them to say. */
export function songKey(arrangement: Arrangement): Key | null {
    const set = readKey(arrangement.key);
    if (set) return set;
    if (!found || found.sources !== arrangement.sources) {
        const heard = new Set(arrangement.tracks.flatMap((track) => track.clips.flatMap((clip) => {
            const source = arrangement.sources?.[clip.sourceId];
            return source?.kind === 'midi' && !playsDrums(arrangement, track, source.notes) ? [source] : [];
        })));
        found = { sources: arrangement.sources, key: findKey([...heard].flatMap((source) => source.notes), found?.key) };
    }
    return found.key;
}
