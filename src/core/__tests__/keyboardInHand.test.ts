/** One keyboard for the whole song: its cable goes to the instrument in hand, and to nobody else's patch. */

import { describe, expect, it } from 'vitest';
import shipped from './fixtures/kinds';
import { patchAfter } from '../joins';
import { chosenInstrument, givenToNew, handedOn, handLines, isEmptySampler, isInstrument, playerOf } from '../keyboardInHand';
import { docFromLines, type Kind } from '../protocol';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
const model = (patch: string[], more: string[] = []) => ({ kinds: KINDS, patch: patchAfter(docFromLines(patch), more), layout: docFromLines([]) });
/** A synth with a track, and a bass the keys play now. */
const SONG = [
    'node keys keys.in', 'node synth audio.poly', 'node bass audio.voice', 'node lane timeline.track', 'node out audio.out',
    'wire lane.notes -> synth.notes', 'wire keys.notes -> bass.notes', 'wire keys.bend -> bass.bend', 'wire keys.sustain -> bass.pedal',
];

describe('the keyboard in hand', () => {
    it('goes to an instrument through its track, with its bend and its pedal, and back', () => {
        const there = handLines(model(SONG), 'keys', 'synth');
        expect(there).toEqual(['unwire bass.notes', 'unwire bass.bend', 'unwire bass.pedal', 'wire keys.notes -> lane.input', 'wire keys.bend -> synth.bend', 'wire keys.sustain -> synth.sustain']);
        const back = handLines(model(SONG, there), 'keys', 'bass');
        expect(back).toEqual(['unwire lane.input', 'unwire synth.bend', 'unwire synth.sustain', 'wire keys.notes -> bass.notes', 'wire keys.bend -> bass.bend', 'wire keys.sustain -> bass.pedal']);
        expect(new Set(model(SONG, [...there, ...back]).patch.wires)).toEqual(new Set(model(SONG).patch.wires));
    });

    it('stays where it is: at the instrument that has it already, and for a card that is none', () => {
        expect(handLines(model(SONG), 'keys', 'bass')).toEqual([]);
        expect(handLines(model(SONG), 'keys', 'out')).toEqual([]);
        // A sound on the canvas is a track: it takes notes in to record them, and plays none.
        expect(isInstrument(KINDS.get('timeline.track'))).toBe(false);
    });

    it('knows a sampler with no sound yet, which nothing would be heard from', () => {
        const empty = ['node pads audio.sampler root1=60'];
        expect(isEmptySampler(model(SONG, empty), 'pads')).toBe(true);
        expect(isEmptySampler(model(SONG, [...empty, 'set pads.zone1 blob:ab:Phrase.wav']), 'pads')).toBe(false);
        expect(isEmptySampler(model(SONG), 'synth')).toBe(false);
    });

    it('leaves what somebody wired: a layer, a cable pulled out, a wheel on something else', () => {
        expect(handLines(model(SONG, ['wire keys.notes -> lane.input']), 'keys', 'synth')).toEqual([]);
        expect(handLines(model(SONG, ['unwire bass.notes']), 'keys', 'synth')).toEqual([]);
        const seen = ['node tint note.colour', 'wire keys.notes -> tint.notes'];
        expect(handLines(model(SONG, seen), 'keys', 'synth')).toEqual(handLines(model(SONG), 'keys', 'synth'));
        const wheel = ['node filter audio.filter', 'wire keys.mod -> filter.cutoff'];
        expect(handLines(model(SONG, wheel), 'keys', 'synth').join()).not.toContain('filter');
        expect(playerOf(model(SONG, ['node pads midi.in', 'wire pads.notes -> synth.notes']))).toBeUndefined();
    });

    it('leaves a controller with what it plays while a card that is hit by hand is chosen, and sends it there by its track', () => {
        const song = SONG.map((line) => line.replace('keys.in', 'midi.in'));
        const pads = (more = 'pedal=1', on = song) => model(on, [`node pads audio.sampler zone1=blob:${'a'.repeat(64)}:audio/wav root1=60 ${more}`, 'node beat timeline.track', 'wire beat.notes -> pads.notes', 'node kit audio.drums']);
        expect(chosenInstrument(pads(), { node: 'pads' })).toBeUndefined();
        expect(chosenInstrument(pads(), { node: 'kit' })).toBeUndefined();
        expect(chosenInstrument(pads(), { track: 'beat' })).toBe('pads');
        // Samples spread over the keyboard are an instrument for it.
        expect(chosenInstrument(pads('pedal=0'), { node: 'pads' })).toBe('pads');
        // The keys of the computer hit whatever is chosen.
        for (const id of ['pads', 'kit']) expect(chosenInstrument(pads(undefined, SONG), { node: id })).toBe(id);
    });

    it('plays the instrument a new track brings, where it plays nothing yet', () => {
        const track = ['node lane timeline.track', 'node lane-voice audio.poly', 'wire lane.notes -> lane-voice.notes'];
        const loose = ['node pads midi.in'];
        expect(givenToNew(model(loose), track)).toEqual([...track, 'wire pads.notes -> lane.input', 'wire pads.bend -> lane-voice.bend', 'wire pads.sustain -> lane-voice.sustain']);
        const busy = [...loose, 'node bass audio.voice', 'wire pads.notes -> bass.notes'];
        expect(givenToNew(model(busy), track)).toEqual(track);
        expect(givenToNew(model(loose), ['node f audio.filter'])).toEqual(['node f audio.filter']);
    });

    it('is handed on when what it plays is taken away, and stays loose when only its cable is', () => {
        expect(handedOn(model(SONG), ['del bass'])).toEqual(['del bass', 'wire keys.notes -> lane.input', 'wire keys.bend -> synth.bend', 'wire keys.sustain -> synth.sustain']);
        for (const lines of [['unwire bass.notes'], ['del out'], ['del keys'], []]) expect(handedOn(model(SONG), lines)).toEqual(lines);
        expect(handedOn(model(['node keys keys.in', 'node bass audio.voice', 'wire keys.notes -> bass.notes']), ['del bass'])).toEqual(['del bass']);
    });
});
