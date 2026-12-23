import { expect, it } from 'vitest';
import { clipName } from '../clipName';
import type { ArrangementClip, Source } from '../types';

const clip = (name?: string): ArrangementClip => ({ sourceId: 's', startTick: 0, lengthTick: 960, ...(name ? { name } : {}) });
const recording = { id: 's', kind: 'audio', name: 'Kick' } as Source;
const notes = { id: 's', kind: 'midi', name: 'Riff', notes: [], lengthTick: 960 } satisfies Source;

it('says what a clip is called where its lane does not say it already', () => {
    expect(clipName(clip('Chorus'), notes, 'Synth')).toBe('Chorus');
    expect(clipName(clip('Synth'), notes, 'Synth')).toBeUndefined();
    expect(clipName(clip(), notes, 'Synth')).toBeUndefined();
    expect(clipName(clip(), recording, 'Drums')).toBe('Kick');
    expect(clipName(clip(), recording, 'Kick')).toBeUndefined();
    expect(clipName(clip('Chorus'), recording, 'Kick')).toBe('Chorus');
});
