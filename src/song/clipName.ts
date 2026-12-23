import type { ArrangementClip, Source } from './types';

/**
 * What a clip says of itself in its lane: a name of its own, or that of its
 * recording. Not what the lane says already.
 */
export function clipName(clip: ArrangementClip, source: Source | undefined, trackName: string): string | undefined {
    const name = clip.name ?? (source?.kind === 'audio' ? source.name : undefined);
    return name === trackName ? undefined : name;
}
