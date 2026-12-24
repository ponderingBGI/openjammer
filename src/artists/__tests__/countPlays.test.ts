import { expect, it } from 'vitest';
import { docFromLines } from '../../core/protocol';
import { songsHeard } from '../countPlays';

const [ONE, TWO] = ['a'.repeat(64), 'b'.repeat(64)];
const PATCH = [`node p1 audio.player song=blob:${ONE}:Lea---Nacht.wav`, `node p2 audio.player song=blob:${TWO}:Mo---Fog.wav`, 'node out audio.out'];
const heard = (lines: string[], values: Record<string, string>) => [...songsHeard({ patch: docFromLines([...PATCH, ...lines]), values: new Map(Object.entries(values)) })];
const BOTH = { 'p1.playing': '1', 'p2.playing': '1' };

it('counts a song that plays and reaches a speaker', () => {
    expect(heard(['wire p1.audio -> out.audio'], BOTH)).toEqual([[ONE, 'Lea---Nacht.wav']]);
    expect(heard(['wire p1.audio -> out.audio'], { 'p1.playing': '0' })).toEqual([]);
    expect(heard(['wire p1.audio -> out.audio', 'set p1.level 0'], BOTH)).toEqual([]);
});

it('counts the rows of a Decks that are heard, not one that runs unheard', () => {
    const decks = ['node decks audio.decks', 'wire p1.audio -> decks.in1', 'wire p2.audio -> decks.in2', 'wire decks.audio -> out.audio'];
    const row = (front: number, coming: number) => heard(decks, { ...BOTH, 'decks.front': String(front), 'decks.coming': String(coming) }).map(([hash]) => hash);
    expect(row(1, 0)).toEqual([ONE]);
    expect(row(1, 2)).toEqual([ONE, TWO]);
    expect(row(2, 0)).toEqual([TWO]);
});
