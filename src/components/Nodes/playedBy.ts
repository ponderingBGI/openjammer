import type { GraphNode } from '../../engine/types';
import { DRUM_BANK, instrumentName, soundfontName, soundfontNumberOf } from '../../core/coreInstruments';
import { voiceFamilyOf } from '../../core/liveFaces';

const numberIn = (data: Record<string, unknown>, port: string) => (typeof data[port] === 'number' && Number.isFinite(data[port]) ? data[port] as number : 0);

/** What a node plays, read as its kind reads its inputs (`voiceFamilyOf`, `soundfontNumberOf`). */
export function playedBy(node: GraphNode, kind: string): Record<string, number> {
    const data = node.data as Record<string, unknown>;
    return kind === 'audio.soundfont'
        ? { bank: soundfontNumberOf(numberIn(data, 'bank'), DRUM_BANK), preset: soundfontNumberOf(numberIn(data, 'preset'), 127) }
        : { family: voiceFamilyOf(numberIn(data, 'family')) };
}

/** What that is called. */
export function playedName(node: GraphNode, kind: string): string {
    const { family = 0, bank = 0, preset = 0 } = playedBy(node, kind);
    return kind === 'audio.soundfont' ? soundfontName(bank, preset) : instrumentName(kind, family);
}
