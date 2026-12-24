import { describe, expect, it } from 'vitest';
import { areNotes, intoPads, isSong, nodesOfSounds, noteIn, soundInput, type KeptSound } from '../dropSounds';
import { playedByHand } from '../playedByHand';
import { docFromLines } from '../protocol';
import { freePad, padsOf, zonesOf } from '../coreSampler';

const sound = (name: string, seconds = 0.4, root: number | null = null): KeptSound => ({ name, constant: `blob:${name.replaceAll(' ', '-')}`, seconds, root });
/** What each node is set to, by input. */
const read = (sounds: readonly KeptSound[]) => nodesOfSounds(sounds).map(({ kind, set }) => ({ kind, byHand: playedByHand(docFromLines([`node new ${kind} ${set}`]).nodes.get('new')!), in: Object.fromEntries(set.split(' ').map((one) => one.split('='))) as Record<string, string> }));
const zones = (ports: Record<string, string>) => Array.from({ length: 8 }, (_, i) => ports[`zone${i + 1}`]).filter(Boolean);
const roots = (ports: Record<string, string>) => zones(ports).map((_, i) => Number(ports[`root${i + 1}`]));

it('a sound let go on a card goes into a sample or a sampler, and on pads it is one more of them', () => {
    expect(soundInput('audio.sample', new Map())).toBe('sample');
    expect(soundInput('audio.sampler', new Map([['zone1', 'blob:a']]))).toBe('zone1');
    expect(soundInput('audio.sampler', new Map([['zone1', 'blob:a'], ['root1', '60'], ['pedal', '1']]))).toBeUndefined();
    expect(soundInput('audio.drums', new Map())).toBeUndefined();
});

it('reads the note a name says, middle C as C4', () => {
    expect(noteIn('Piano C4.wav')).toMatchObject({ note: 60, rest: 'Piano ' });
    expect(noteIn('vln_Bb3_soft.wav')).toMatchObject({ note: 58, rest: 'vln__soft' });
    expect(noteIn('Grand F#-1.flac')?.note).toBe(6);
    expect(['kick.wav', 'loop 120.wav', 'Bass808.wav', 'take2.wav'].map(noteIn)).toEqual([null, null, null, null]);
});

describe('sounds let go together', () => {
    it('are pads when they are short, the kick first, each heard to its end', () => {
        const [pads, ...more] = read(['HiHatOpen.wav', 'SnareDrum.wav', '10 perc.wav', 'BD 808.wav', '2 perc.wav'].map((name) => sound(name)));
        expect(more).toEqual([]);
        expect(pads).toMatchObject({ kind: 'audio.sampler', byHand: true, in: { attack: '0', sustain: '1', pedal: '1' } });
        expect(zones(pads!.in)).toEqual(['blob:BD-808.wav', 'blob:SnareDrum.wav', 'blob:HiHatOpen.wav', 'blob:2-perc.wav', 'blob:10-perc.wav']);
        expect(padsOf(zonesOf({ ...pads!.in, ...Object.fromEntries(roots(pads!.in).map((root, i) => [`root${i + 1}`, root])) }), 1).map(({ n }) => n)).toEqual([1, 2, 3, 4, 5]);
    });

    it('fill eight pads and then the next ones; a long one, and one alone, is a card of its own', () => {
        expect(read(Array.from({ length: 17 }, (_, i) => sound(`hit ${i}.wav`))).map((node) => zones(node.in).length || node.kind)).toEqual([8, 8, 'audio.sample']);
        expect(read([sound('kick.wav'), sound('vocals.wav', 180), sound('snare.wav')]).map(({ kind }) => kind)).toEqual(['audio.sampler', 'audio.sample']);
        expect(read([sound('kick.wav')])).toEqual([{ kind: 'audio.sample', byHand: false, in: { sample: 'blob:kick.wav' } }]);
    });

    it('are one instrument when each has a note of its own, however long they are', () => {
        const [piano, ...more] = read(['Piano C5.wav', 'Piano A2.wav', 'Piano F#3.wav'].map((name) => sound(name, 12)));
        expect(more).toEqual([]);
        expect(piano).toMatchObject({ kind: 'audio.sampler', byHand: false });
        expect(roots(piano!.in)).toEqual([45, 54, 72]);
        expect(padsOf(zonesOf({ zone1: 'blob:a', root1: 45, zone2: 'blob:b', root2: 54 }), 1)).toEqual([]);
        // What the files say counts as well.
        expect(roots(read([sound('a.wav', 1, 40), sound('b.wav', 1, 52)])[0]!.in)).toEqual([40, 52]);
    });

    it('take samples from all over the keyboard when there are more than a sampler holds', () => {
        const [piano] = read(Array.from({ length: 5 * 7 }, (_, i) => sound(`p ${'CDEFGAB'[i % 7]}${1 + Math.floor(i / 7)}.wav`)));
        expect(roots(piano!.in)).toHaveLength(8);
        expect(roots(piano!.in).at(0)).toBe(24);
        expect(roots(piano!.in).at(-1)).toBe(83);
    });

    it('are takes and no notes when they are drums: kick_a1 is no A', () => expect(read([sound('kick_a1.wav'), sound('kick_a2.wav')])[0]!.byHand).toBe(true));
});

it('a pad that is taken out leaves its key to the next one', () => {
    const pads = padsOf(zonesOf({ zone1: 'blob:a', root1: 60, zone3: 'blob:c', root3: 64 }), 1);
    expect(pads.map(({ n }) => n)).toEqual([1, 3]);
    expect(freePad(pads)).toBe(62);
    // Without the pedal they are keys to hold, and so an instrument.
    expect(padsOf(zonesOf({ zone1: 'blob:a', root1: 60, zone3: 'blob:c', root3: 64 }), 0)).toEqual([]);
});

describe('sounds let go on a card of pads', () => {
    const sets = new Map([['pedal', '1'], ['zone1', 'blob:a'], ['root1', '60'], ['zone3', 'blob:c'], ['root3', '64']]);
    const free = () => false;

    it('are more pads, the kick first, on the keys and inputs that are free', () => {
        const { set, rest } = intoPads(sets, (port) => port === 'zone4', [sound('snare.wav'), sound('kick.wav'), sound('song.wav', 60)]);
        expect(set).toEqual([['zone2', 'blob:kick.wav'], ['root2', '62'], ['zone5', 'blob:snare.wav'], ['root5', '65']]);
        expect(rest.map(({ name }) => name)).toEqual(['song.wav']);
    });

    it('go beside it once it is full, and all of them when it has no pads', () => {
        const many = Array.from({ length: 8 }, (_, i) => sound(`hit ${i}.wav`));
        expect(intoPads(sets, free, many)).toMatchObject({ set: { length: 12 }, rest: [{ name: 'hit 6.wav' }, { name: 'hit 7.wav' }] });
        expect(intoPads(new Map([['zone1', 'blob:a']]), free, many)).toMatchObject({ set: [], rest: many });
    });
});

describe('a song among sounds', () => {
    const song = (name: string, start: 'bar' | 'phrase', repeat: boolean) => ({ name, constant: `blob:${'a'.repeat(64)}:${name}`, seconds: 200, root: null, song: { start, repeat } });
    it('is played by a player: a song comes in with a phrase, a loop with a bar and round and round', () => {
        expect(nodesOfSounds([song('one.flac', 'phrase', false)])).toEqual([{ kind: 'audio.player', set: `song=blob:${'a'.repeat(64)}:one.flac start=3` }]);
        expect(nodesOfSounds([song('two.flac', 'bar', true)])[0]!.set).toMatch(/two\.flac repeat=1$/);
    });
    it('stays beside the pads that short sounds become', () => {
        const hit = (name: string) => ({ name, constant: `blob:${'b'.repeat(64)}:${name}`, seconds: 0.3, root: null });
        expect(nodesOfSounds([song('one.flac', 'phrase', false), hit('kick.wav'), hit('snare.wav')]).map(({ kind }) => kind)).toEqual(['audio.sampler', 'audio.player']);
    });
    it('begins past ten seconds, and the notes of one instrument are none', () => {
        expect([9.9, 10.1].map(isSong)).toEqual([false, true]);
        expect(areNotes(['Piano C3.wav', 'Piano D3.wav'])).toBe(true);
        expect(areNotes(['Piano C3.wav'])).toBe(false);
        expect(areNotes(['one.wav', 'two.wav'])).toBe(false);
    });
});
