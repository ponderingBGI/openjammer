import type { Arrangement, ArrangementTrack } from './types';

export interface RecordTrackBinding {
    trackId: string;
    ref: string;
    node: number;
    kind: 'audio' | 'midi';
    inputLabel: string;
}

export function punchRecordState(enabled: boolean, range: { startTick: number; endTick?: number } | undefined, tick: number): 'off' | 'inside' | 'outside' {
    if (!enabled || !range?.endTick) return 'off';
    return tick >= range.startTick && tick < range.endTick ? 'inside' : 'outside';
}

/** Kinds of the node a track plays through that record sound: a microphone, or on the core the track's `audio.recorder`. */
const AUDIO_KINDS = new Set(['microphone', 'audio.in', 'audio.recorder']);

export function trackRecordKind(arrangement: Arrangement, track: ArrangementTrack): 'audio' | 'midi' {
    return AUDIO_KINDS.has(arrangement.graph.nodes.find((node) => node.ref === track.ref)?.type ?? '') ? 'audio' : 'midi';
}

export function trackRecordInput(arrangement: Arrangement, track: ArrangementTrack): string {
    const node = arrangement.graph.nodes.find((item) => item.ref === track.ref);
    if (node?.type === 'audio.recorder' || node?.type === 'audio.in') return 'Audio input';
    if (node?.type !== 'microphone') return 'MIDI';
    const device = node.data?.deviceId;
    return typeof device === 'string' && device !== 'default' ? device : 'Default input';
}
