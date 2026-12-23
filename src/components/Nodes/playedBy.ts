import type { GraphNode } from '../../engine/types';
import { DRUM_BANK, soundfontName, soundfontNumberOf } from '../../core/coreInstruments';
import { VOICE_FAMILIES, voiceFamilyOf } from '../../core/liveFaces';

/** The kinds that play one instrument out of many. */
export type Playing = 'audio.voice' | 'audio.soundfont';

const numberIn = (data: Record<string, unknown>, port: string) => (typeof data[port] === 'number' && Number.isFinite(data[port]) ? data[port] as number : 0);

/** What a node plays, read as its kind reads its inputs (`voiceFamilyOf`, `soundfontNumberOf`). */
export function playedBy(node: GraphNode, kind: Playing): Record<string, number> {
    const data = node.data as Record<string, unknown>;
    return kind === 'audio.voice'
        ? { family: voiceFamilyOf(numberIn(data, 'family')) }
        : { bank: soundfontNumberOf(numberIn(data, 'bank'), DRUM_BANK), preset: soundfontNumberOf(numberIn(data, 'preset'), 127) };
}

/** What that is called. */
export function playedName(node: GraphNode, kind: Playing): string {
    const { family = 0, bank = 0, preset = 0 } = playedBy(node, kind);
    return kind === 'audio.voice' ? VOICE_FAMILIES[family]! : soundfontName(bank, preset);
}
