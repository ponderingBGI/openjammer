/** What a person put on the pads of a song, in the next song of the set. */

import { beforeEach, describe, expect, it } from 'vitest';
import { useDevices } from '../../midi/deviceStore';
import { readDoes, writeDoes } from '../../midi/does';
import { MINILAB_3 } from '../../midi/minilab3';
import { doesHere, forgetPadsBefore, takePadsAlong, withPadsBefore } from '../padsAlong';
import { docFromLines, quoteText } from '../protocol';

const PORT = 'Minilab3 MIDI';
const OWN = 'loop=105 stop=106 play=107 record=108 tap=109';
const song = (does: string | null, more = '') => ({ patch: docFromLines(`node keys midi.in name=${quoteText(PORT)}${does === null ? '' : ` does=${quoteText(does)}`}\n${more}`.split('\n')), insides: new Map() });
const here = (does: string | null, more?: string) => doesHere(song(does, more), 'keys', true);

beforeEach(() => {
    sessionStorage.clear();
    useDevices.setState({ library: [MINILAB_3] });
});

describe('the pads of the song before', () => {
    it('press the same in the next song, and nothing in a project from outside the set', () => {
        takePadsAlong(song(`${OWN} next=n40@10`), true);
        expect(here(OWN)).toBe(`${OWN} next=n40@10`);
        expect(here(null)).toBe(`${OWN} next=n40@10`);
        expect(here(`${OWN} next=n40@10`)).toBeNull();
        expect(doesHere(song(OWN), 'keys', false)).toBeNull();
        takePadsAlong(song(`${OWN} next=n40@10`), false);
        expect(here(OWN)).toBeNull();
    });

    it('go on through a song that has no card of the device', () => {
        takePadsAlong(song(`${OWN} next=n40@10`), true);
        takePadsAlong({ patch: docFromLines(['node out audio.out']), insides: new Map() }, true);
        expect(here(OWN)).toBe(`${OWN} next=n40@10`);
        // Its card has come, and nothing is on it yet.
        takePadsAlong(song(OWN), true);
        expect(here(OWN)).toBe(`${OWN} next=n40@10`);
        takePadsAlong(song(`${OWN} next=n41@10`), true);
        expect(here(OWN)).toBe(`${OWN} next=n41@10`);
    });

    it('have no more say once a hand changed a pad of that device here', () => {
        takePadsAlong(song(`${OWN} next=n40@10`), true);
        forgetPadsBefore('nanoKONTROL2');
        expect(here(OWN)).toBe(`${OWN} next=n40@10`);
        forgetPadsBefore(PORT);
        expect(here(OWN)).toBeNull();
    });

    it('leave a pad alone that turns something there', () => {
        takePadsAlong(song(`${OWN} next=n40@10`), true);
        expect(here(OWN, 'node out audio.out\nset keys.map "p5=n40@10t~0"\nwire keys.p5 -> out.mute\n')).toBeNull();
    });
});

it('a button and a pad the next song uses otherwise stay as they are', () => {
    const own = readDoes('play=107 stop=106');
    const along = (does: string, before: string) => writeDoes(withPadsBefore(readDoes(does), readDoes(before), own, () => false));
    // Chosen there: it wins.
    expect(along('play=n36@10 stop=106', 'play=n40@10 stop=106')).toBe('play=n36@10 stop=106');
    expect(along('play=107 loop=n40@10', 'record=n40@10')).toBe('play=107 loop=n40@10');
    // Only as the device came: the hand's choice wins.
    expect(along('play=107 stop=106', 'play=n40@10 stop=106')).toBe('play=n40@10 stop=106');
    expect(along('play=107 stop=106', 'next=106')).toBe('play=107 next=106');
    // A part of the song before is none of this one.
    expect(along('play=107', 'section.chorus=n40@10')).toBe('play=107');
});
