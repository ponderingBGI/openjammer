/** Which outputs together are the song that a microphone hears out of the loudspeakers. */

import { describe, expect, it } from 'vitest';
import shipped from './fixtures/kinds';
import type { CoreSession } from '../CoreSession';
import { docFromLines, type Kind } from '../protocol';
import { SongBeside, songBeside } from '../songBeside';

const known = new Map((shipped as unknown as Kind[]).map((kind) => [kind.id, kind]));
const PATCH = [
    'node mic audio.in', 'node voice timeline.track', 'node warm audio.filter',
    'node riff timeline.track', 'node synth audio.poly', 'node mix audio.gain', 'node out audio.out',
    'wire mic.audio -> voice.sound', 'wire voice.audio -> warm.audio',
    'wire riff.notes -> synth.notes', 'wire synth.audio -> mix.audio', 'wire mix.audio -> out.audio',
];
const beside = (more: string[], mic = 'mic') => Object.fromEntries([...songBeside(docFromLines([...PATCH, ...more]), mic, known)].map(([ref, { mine }]) => [ref, mine]));

describe('the song beside a microphone', () => {
    it('is what goes to the speaker, as near to it as no microphone is in it', () => {
        expect(beside([])).toEqual({ 'mix.audio': false });
    });
    it('is taken before the track of the microphone where both go to one speaker', () => {
        const patch = [...PATCH.filter((line) => !line.includes('-> out')), 'node all audio.gain', 'wire all.audio -> out.audio'];
        const found = songBeside(docFromLines([...patch, 'node sum audio.mix', 'wire mix.audio -> sum.a', 'wire warm.audio -> sum.b', 'wire sum.audio -> all.audio']), 'mic', known);
        expect(Object.fromEntries(found)).toEqual({ 'mix.audio': { mine: false }, 'voice.audio': { mine: true } });
    });
    it('is nothing where only the microphone is heard', () => {
        expect([...songBeside(docFromLines(['node mic audio.in', 'node out audio.out', 'wire mic.audio -> out.audio']), 'mic', known)]).toEqual([]);
    });
});

it('can not be told of before it was heard, or where it is too many sounds', async () => {
    const heard: string[] = [];
    const session = (patch: string[]) => ({
        patch: docFromLines(patch), kinds: known,
        tap: async (ref: string, since = 0) => { heard.push(ref); return { frame: since, rate: 48000, channels: 1, samples: new Float32Array(4800) }; },
    }) as unknown as CoreSession;
    const song = new SongBeside(session(PATCH));
    expect(song.beside('mic')).toBeNull();
    await song.hear(['mic']);
    expect(song.beside('mic')).toHaveLength(1);
    expect(heard).toEqual(['mix.audio']);

    const many = Array.from({ length: 13 }, (_, i) => [`node s${i} audio.poly`, `node o${i} audio.out`, `wire s${i}.audio -> o${i}.audio`]).flat();
    const tooMany = new SongBeside(session(many));
    await tooMany.hear(['mic']);
    expect(tooMany.beside('mic')).toBeNull();
});
