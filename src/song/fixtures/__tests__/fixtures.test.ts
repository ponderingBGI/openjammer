import { describe, expect, it } from 'vitest';
import { buildDenseEdit } from '../denseEdit';
import { buildFirstLight } from '../../songs/firstLight';
import { buildHundredTracks } from '../hundredTracks';
import { buildPathological } from '../pathological';

const stable = (value: unknown) => JSON.stringify(value);

describe.each([
    ['firstLight', buildFirstLight],
    ['hundredTracks', buildHundredTracks],
    ['denseEdit', buildDenseEdit],
    ['pathological', buildPathological],
] as const)('%s fixture', (_name, build) => {
    it('is byte-deterministic', () => {
        const first = build();
        const second = build();
        expect(stable(first)).toBe(stable(second));
    });
});

it('hundredTracks preserves the doctrine scale and mixed media', () => {
    const fixture = buildHundredTracks();
    expect(fixture.tracks).toHaveLength(100);
    expect(fixture.tracks.flatMap((track) => track.clips)).toHaveLength(2_000);
    const sources = Object.values(fixture.sources ?? {});
    expect(sources.filter((source) => source.kind === 'midi').flatMap((source) => source.notes)).toHaveLength(40_000);
    expect(sources.some((source) => source.kind === 'audio')).toBe(true);
});
