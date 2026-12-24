import { describe, expect, it } from 'vitest';
import { isSung, lineFrom, nextToTime, readWords, startsAt, tappedBeat, withChordsIn, writtenOut } from '../words';

const TIME = { perBar: 4, bpm: 240, bars: 1 };
const starts = (text: string, time = TIME) => readWords(text, time).map(({ words, starts: at }) => `${at.join(',')} ${words}`.trim());

describe('the words of a song', () => {
    it('start where the kind says they do', () => {
        // The song of `text_lyrics_gives_the_line_that_is_sung` in `core/oj/tests/kinds.rs`: a bar is a second there.
        const song = '[Verse]\nHello\n\n[ar: me]\n99 red balloons\n[4.3] [quietly] the [C#m7]si[G]de\n[0:05][0:07]la la\nend';
        expect(starts(song)).toEqual(['Verse', '0 Hello', '4', '8 99 red balloons', '14 the side', '20,28 la la', '32 end']);
        expect(readWords(song, TIME).filter(isSung).map(({ row }) => row)).toEqual([1, 4, 5, 6, 7]);
        expect(starts('[2.x] [ no end\n[1:75] later')).toEqual(['0 [ no end', '540 later']);
    });

    it('have their chords above them', () => {
        const [line, alone] = readWords('[2] [G]Carry me [ C ]home[D]\n[Am G]', TIME);
        expect(line).toMatchObject({ words: 'Carry me home', starts: [4], above: [{ at: 0, says: 'G' }, { at: 9, says: 'C' }, { at: 13, says: 'D' }] });
        expect(alone).toMatchObject({ note: true, words: 'Am G' });
        expect(startsAt('[2][G]Carry me [C]home', 0, 9, TIME)).toBe('[3.2] [G]Carry me [C]home');
    });

    it('take in the chords that were on a line above them', () => {
        expect(withChordsIn('Am  | G/B\n\n[Verse 1]\nG        C#m7      D\nCarry me home\nAm I the one\nA hard rain')).toBe('[Am | G/B]\n\n[Verse 1]\n[G]Carry me [C#m7]home [D]\nAm I the one\nA hard rain');
        expect(withChordsIn('{title: Home}\n{soc}\n[G]Carry me\n{eoc}\n{c: slowly}\nhome')).toBe('[Chorus]\n[G]Carry me\n[slowly]\nhome');
        const plain = '[1] Hello\n\n[0:12.5] there [x]';
        expect(withChordsIn(plain)).toBe(plain);
    });

    it('take the beat a hand means, though it comes a little late', () => {
        expect(tappedBeat(8.05, 120)).toBe(8);
        expect(tappedBeat(8.6, 120)).toBe(8);
        expect(tappedBeat(7.9, 120)).toBe(8);
        expect(tappedBeat(0.1, 120)).toBe(0);
    });

    it('get their times one after another', () => {
        let text = '[Verse]\nOne\n[quietly] Two\n\nThree';
        expect(nextToTime(text, 0, TIME)).toBe(1);
        text = startsAt(text, 1, 4, TIME);
        expect(nextToTime(text, 5, TIME)).toBe(2);
        text = startsAt(text, 2, 6, TIME);
        expect(text).toBe('[Verse]\n[2] One\n[2.3] [quietly] Two\n\nThree');
        // The pause would have come after the line that starts here: it goes before it.
        expect(startsAt(text, 4, 8, TIME)).toBe('[Verse]\n[2] One\n[2.3] [quietly] Two\n[3]\n[3] Three');
        expect(startsAt(text, 4, 40, TIME)).toBe('[Verse]\n[2] One\n[2.3] [quietly] Two\n\n[11] Three');
        // Done again, a line has the new time only.
        expect(startsAt('[2] One', 0, 12, TIME)).toBe('[4] One');
        expect(nextToTime('[1] One\n[2] Two', 9, TIME)).toBeNull();
    });

    it('that come again are written out before each is given its time', () => {
        expect(writtenOut('[Verse]\n[1] a\n[Chorus]\n[2][4] la\n[3] b\n[end]', TIME)).toBe('[Verse]\n[1] a\n[Chorus]\n[2] la\n[3] b\n[4] la\n[end]');
        expect(writtenOut('a\nb', TIME)).toBe('a\nb');
    });

    it('are gone through line by line', () => {
        const text = '[1][3] la\n\n[2] b';
        expect(lineFrom(text, 0, 1, TIME)).toEqual({ row: 2, at: 4 });
        expect(lineFrom(text, 4, 1, TIME)).toEqual({ row: 0, at: 8 });
        expect(lineFrom(text, 8, 1, TIME)).toBeNull();
        expect(lineFrom(text, 8, -1, TIME)).toEqual({ row: 2, at: 4 });
        expect(lineFrom(text, 0, -1, TIME)).toBeNull();
    });
});
