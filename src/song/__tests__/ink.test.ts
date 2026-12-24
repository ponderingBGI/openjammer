/**
 * What is played is kept with no Record: which notes are one phrase, where it
 * stands, and the clip it becomes.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { emptySong } from '../emptySong';
import { PHRASE_GAP_MS, PHRASE_NOTES, phraseEdit, phraseLies, phraseWindow, shownPhrase, useInk, wetPhrases, type InkPlace } from '../ink';
import type { Arrangement, ArrangementClip } from '../types';
import { timebase } from '../time';
import { applyVerbs, type Verb } from '../verbs';

/** 120 bpm at 960 ticks a beat: 1.92 ticks a millisecond, a bar in 2 s. */
const BAR = 3840;
const IN_FOUR = timebase({ ppq: 960, tempoBpm: 120 });
const TICKS_PER_MS = 1.92;
const held = (tick = 0): InkPlace => ({ tick, rolling: false, ticksPerMs: TICKS_PER_MS });
const rolling = (tick: number): InkPlace => ({ tick, rolling: true, ticksPerMs: TICKS_PER_MS });

const { press, release, pedal, look, wipe, setKept, clear } = useInk.getState();
const phrases = () => useInk.getState().phrases;
const shown = () => shownPhrase(useInk.getState(), 'keys');

/** One note, `ms` long. */
function strike(pitch: number, at: number, place: InkPlace = held(), ms = 100) {
    press('keys', pitch, 100, at, place);
    release('keys', pitch, at + ms);
}

beforeEach(clear);

describe('a phrase', () => {
    it('stays with the instrument it was played on when the keyboard goes to another', () => {
        press('keys', 60, 100, 5000, held(), 'synth');
        release('keys', 60, 5100);
        press('keys', 36, 100, 5200, held(), 'drums');
        expect(phrases().map(({ on, notes }) => [on, notes.length])).toEqual([['synth', 1], ['drums', 1]]);
        expect(shownPhrase(useInk.getState(), 'synth')!.notes[0]).toMatchObject({ pitch: 60 });
        expect(shownPhrase(useInk.getState(), 'drums')!.notes[0]).toMatchObject({ pitch: 36 });
    });

    describe('on two instruments at once', () => {
        const both = (pitch: number) => ['synth', 'strings'].map((instrument) => ({ instrument, pitch }));

        it('is in the lane of each, and one key up ends both', () => {
            press('keys', 60, 100, 5000, held(), both(60));
            release('keys', 60, 5500);
            expect(phrases().map(({ on, notes }) => [on, notes])).toEqual([['synth', [{ tick: 0, durTick: 960, pitch: 60, vel: 100 }]], ['strings', [{ tick: 0, durTick: 960, pitch: 60, vel: 100 }]]]);
        });

        it('comes in where the second hand does, not where the first began', () => {
            const place = { ...held(), together: ['bass', 'synth'] };
            press('keys', 40, 100, 5000, place, [{ instrument: 'bass', pitch: 40 }]);
            press('keys', 72, 100, 5500, place, [{ instrument: 'synth', pitch: 72 }]);
            expect(phrases().map(({ on, startTick, notes }) => [on, startTick, notes[0]!.tick])).toEqual([['bass', 0, 0], ['synth', 0, 960]]);
        });

        it('lets go of the key that was pressed where another note is heard', () => {
            press('keys', 60, 100, 5000, held(), [{ instrument: 'bass', pitch: 48 }]);
            release('keys', 48, 5100);
            expect(phrases()[0]!.notes[0]!.down).toBe('key');
            release('keys', 60, 5500);
            expect(phrases()[0]!.notes).toEqual([{ tick: 0, durTick: 960, pitch: 48, vel: 100 }]);
        });

        it('is kept at one place, also where only one of them has no room', () => {
            press('keys', 60, 100, 5000, { ...held(), together: ['synth', 'strings'], room: 2 * BAR }, both(60));
            release('keys', 60, 5500);
            const full = { clips: [{ id: 'c', sourceId: 's', startTick: 0, lengthTick: 2 * BAR }] };
            expect([full, { clips: [] }].map((track, i) => phraseWindow(phrases()[i]!, track, IN_FOUR).from)).toEqual([2 * BAR, 2 * BAR]);
        });
    });

    it('holds a key while a pad of the same pitch is hit', () => {
        press('keys', 36, 100, 5000, held(), 'synth', 1);
        press('keys', 36, 100, 5100, held(), 'drums', 10);
        release('keys', 36, 5150, 10);
        release('keys', 36, 5500, 1);
        expect(phrases().map(({ on, notes }) => [on, notes[0]!.durTick])).toEqual([['synth', 960], ['drums', 96]]);
    });

    it('begins with its first note, and holds each as long as the finger did', () => {
        strike(60, 5000, held(), 500);
        strike(64, 5500, held(), 250);
        expect(phrases()).toHaveLength(1);
        expect(phrases()[0]!.notes).toEqual([
            { tick: 0, durTick: 960, pitch: 60, vel: 100 },
            { tick: 960, durTick: 480, pitch: 64, vel: 100 },
        ]);
    });

    it('goes on in another when it is played for ever, each where it was heard', () => {
        for (let i = 0; i <= PHRASE_NOTES; i++) strike(60, i * 100, rolling(i * 192), 50);
        expect(phrases().map(({ startTick, notes }) => [startTick, notes.length])).toEqual([[0, PHRASE_NOTES], [PHRASE_NOTES * 192, 1]]);
    });

    it('ends when the hands are off the keys for a while, not while one is held', () => {
        press('keys', 48, 100, 0, held());
        strike(60, PHRASE_GAP_MS * 2);
        expect(phrases()).toHaveLength(1);
        release('keys', 48, PHRASE_GAP_MS * 2 + 200);
        strike(60, PHRASE_GAP_MS * 3 + 150);
        expect(phrases()).toHaveLength(1);
        strike(60, PHRASE_GAP_MS * 4 + 300);
        expect(phrases()).toHaveLength(2);
    });

    it('is another one from another place, another keyboard, or once it is kept', () => {
        strike(60, 0);
        strike(60, 200, held(BAR));
        expect(phrases()).toHaveLength(2);
        press('pads', 36, 100, 300, held(BAR));
        expect(phrases().map((phrase) => phrase.node)).toEqual(['keys', 'keys', 'pads']);
        setKept(phrases()[1]!.id, true);
        strike(60, 400, held(BAR));
        expect(phrases()).toHaveLength(4);
    });

    it('is a whole chord, also where the playhead stands between two ticks', () => {
        // Seconds to samples to ticks: bar 2 at 133 bpm.
        for (const pitch of [60, 64, 67]) press('keys', pitch, 100, 0, held(BAR + 0.0203));
        expect(phrases()).toHaveLength(1);
        expect(phrases()[0]!.notes).toHaveLength(3);
    });

    it('is another one after undo, so that redo loses nothing', () => {
        strike(60, 0);
        setKept(phrases()[0]!.id, true, { made: ['n1'] });
        setKept(phrases()[0]!.id, false);
        strike(64, 200);
        expect(phrases().map((phrase) => phrase.notes.map((note) => note.pitch))).toEqual([[60], [64]]);
    });

    it('goes on along the rolling song, and not over a jump in it', () => {
        strike(60, 0, rolling(1000));
        strike(62, 1000, rolling(1000 + 1920));
        expect(phrases()).toHaveLength(1);
        expect(phrases()[0]).toMatchObject({ startTick: 1000, along: true });
        // The loop took the song back to its start.
        strike(64, 1200, rolling(0));
        expect(phrases()).toHaveLength(2);
    });

    it('holds a note on the pedal until the foot is up, and ends one struck again', () => {
        pedal('keys', true, 0);
        strike(60, 0, held(), 100);
        expect(phrases()[0]!.notes[0]!.down).toBe('pedal');
        press('keys', 60, 90, 500, held());
        expect(phrases()[0]!.notes[0]).toEqual({ tick: 0, durTick: 960, pitch: 60, vel: 100 });
        release('keys', 60, 600);
        pedal('keys', false, 1000);
        expect(phrases()[0]!.notes[1]).toEqual({ tick: 960, durTick: 960, pitch: 60, vel: 90 });
    });

    it('lets go of every key at once', () => {
        press('keys', 60, 100, 0, held());
        press('keys', 64, 100, 0, held());
        release('keys', null, 500);
        expect(phrases()[0]!.notes.every((note) => !note.down && note.durTick === 960)).toBe(true);
    });
});

describe('the phrase a lane shows', () => {
    beforeEach(() => {
        for (const at of [0, 10_000, 20_000]) strike(60, at);
    });
    const at = (index: number) => phrases()[index]!;

    it('is the latest, and the ones before it are a press back', () => {
        expect(shown()).toBe(at(2));
        look('keys', -1);
        expect(shown()).toBe(at(1));
        look('keys', -1);
        look('keys', -1);
        expect(shown()).toBe(at(0));
        look('keys', 1);
        expect(shown()).toBe(at(1));
        // Played again, the new one shows.
        strike(62, 30_000);
        expect(shown()).toBe(at(3));
    });

    it('is none once the latest was kept or wiped: an older one does not come up by itself', () => {
        setKept(at(2).id, true);
        expect(shown()).toBeNull();
        setKept(at(2).id, false);
        expect(shown()).toBe(at(2));
        wipe(at(2).id);
        expect(shown()).toBeNull();
        expect(wetPhrases(phrases(), 'keys')).toHaveLength(2);
    });
});

describe('where a phrase stands', () => {
    const clip = (startTick: number, lengthTick: number): ArrangementClip => ({ id: `c${startTick}`, sourceId: 's', startTick, lengthTick });

    it('is where the playhead stands, in whole bars', () => {
        strike(60, 0, held(960), 2500);
        expect(phraseWindow(phrases()[0]!, undefined, IN_FOUR)).toEqual({ from: 960, to: 960 + 2 * BAR, notesAt: 960 });
    });

    it('is after what is there already, when it does not fit', () => {
        strike(60, 0, held(0));
        const phrase = phrases()[0]!;
        expect(phraseWindow(phrase, { clips: [clip(0, BAR), clip(BAR, 1000)] }, IN_FOUR).from).toBe(2 * BAR);
        expect(phraseWindow(phrase, { clips: [clip(2 * BAR, BAR)] }, IN_FOUR).from).toBe(0);
        expect(phraseLies(phrase, { clips: [clip(0, 2 * BAR)] }, IN_FOUR)[0]).toBe(2 * BAR);
    });

    it('is where it was heard, played along: the bars round it, cut to the room there is', () => {
        strike(60, 0, rolling(BAR + 1000), 500);
        const phrase = phrases()[0]!;
        expect(phraseWindow(phrase, undefined, IN_FOUR)).toEqual({ from: BAR, to: 2 * BAR, notesAt: BAR + 1000 });
        expect(phraseWindow(phrase, { clips: [clip(0, BAR + 500), clip(BAR + 3000, BAR)] }, IN_FOUR)).toEqual({ from: BAR + 500, to: BAR + 3000, notesAt: BAR + 1000 });
        // The clip begins with its bar, what was played where it was heard.
        expect(phraseLies(phrase, undefined, IN_FOUR)).toEqual([BAR + 1000, BAR + 1960]);
    });
});

describe('what a phrase becomes in the song', () => {
    let count = 0;
    const mint = (prefix: string) => `${prefix}${++count}`;

    it('has its notes where they were played, in one step', () => {
        strike(60, 0, rolling(BAR + 960), 500);
        strike(67, 500, rolling(BAR + 1920), 500);
        const made = phraseEdit(emptySong('Piano'), 'track-1', phrases()[0]!, IN_FOUR, 1000, mint);
        expect(made.verbs).toHaveLength(1);
        const [source, clip] = (made.verbs[0] as Extract<Verb, { kind: 'compound' }>).verbs;
        expect(source).toMatchObject({ kind: 'addSource', source: { kind: 'midi', name: 'Piano', lengthTick: BAR, notes: [{ tick: 960, durTick: 960, pitch: 60, vel: 100 }, { tick: 1920, durTick: 960, pitch: 67 }] } });
        expect(clip).toMatchObject({ kind: 'addClip', trackId: 'track-1', clip: { startTick: BAR, lengthTick: BAR } });
        expect(made.selectedClipIds).toHaveLength(1);
    });

    it('ends a note still held where it is kept', () => {
        press('keys', 60, 100, 0, held());
        const made = phraseEdit(emptySong(), 'track-1', phrases()[0]!, IN_FOUR, 500, mint);
        expect(JSON.stringify(made.verbs)).toContain('"durTick":960');
        expect(JSON.stringify(made.verbs)).not.toContain('down');
    });

    const clip = (startTick = 0, more: Partial<ArrangementClip> = {}): ArrangementClip => ({ id: `c${startTick}`, sourceId: 's', startTick, lengthTick: BAR, ...more });
    const songWith = (...clips: ArrangementClip[]) => {
        const song = emptySong();
        song.sources = { s: { id: 's', kind: 'midi', name: 'Loop', lengthTick: 2 * BAR, notes: [{ id: 'n0', tick: 0, durTick: 960, pitch: 48, vel: 90 }] } };
        song.tracks[0]!.clips = clips;
        return song;
    };
    const verbsOf = (song: Arrangement) => {
        const made = phraseEdit(song, 'track-1', phrases()[0]!, IN_FOUR, 500, mint);
        return { made, verbs: (made.verbs[0] as Extract<Verb, { kind: 'compound' }>).verbs };
    };

    it('joins the clip it was played over, so all that was heard together stays', () => {
        strike(60, 0, rolling(BAR + 960), 500);
        // The clip shows its source from its second bar on, and the last note runs over its end.
        strike(64, 1400, rolling(BAR + 960 + 2688), 500);
        const { made, verbs } = verbsOf(songWith(clip(BAR, { sourceStart: BAR })));
        expect(verbs).toMatchObject([
            { kind: 'addNote', sourceId: 's', index: 1, note: { tick: BAR + 960, durTick: 960, pitch: 60 } },
            { kind: 'addNote', sourceId: 's', index: 2, note: { tick: BAR + 3648, durTick: BAR - 3648, pitch: 64 } },
        ]);
        expect(made.selectedClipIds).toEqual([`c${BAR}`]);
    });

    it('fills the room between clips with one of its own', () => {
        strike(60, 0, rolling(BAR - 960), 400);
        strike(62, 500, rolling(BAR), 400);
        strike(64, 2500, rolling(2 * BAR), 400);
        const { made, verbs } = verbsOf(songWith(clip(0), clip(2 * BAR, { sourceStart: BAR })));
        expect(verbs.map((verb) => verb.kind)).toEqual(['addNote', 'addSource', 'addClip', 'addNote']);
        expect(verbs[2]).toMatchObject({ clip: { startTick: BAR, lengthTick: BAR } });
        expect(made.selectedNoteIds).toHaveLength(3);
    });

    it('is heard with a clip that takes no notes, and does not lie over it', () => {
        strike(60, 0, rolling(0), 500);
        for (const kept of [{ mute: true }, { locked: true }, { domain: 'samples' }] as const) {
            const added = (more: Partial<ArrangementClip>) => (verbsOf(songWith(clip(0, { ...kept, ...more }))).verbs[1] as Extract<Verb, { kind: 'addClip' }>).clip;
            expect(added({}).layerIndex ?? 0).toBe(0);
            expect(added({ layerIndex: 2 }).layerIndex).toBe(2);
        }
    });

    it('is heard once, where it was played, over copies that share their notes', () => {
        for (const bar of [0, 1, 2]) strike(60 + bar, bar * 2000, rolling(bar * BAR), 100);
        const song = songWith(clip(0), clip(BAR), clip(2 * BAR));
        const next = applyVerbs(song, verbsOf(song).verbs).next;
        const heard = next.tracks[0]!.clips.flatMap((item) => {
            const source = next.sources![item.sourceId]!;
            return source.kind === 'midi' ? source.notes.map((note) => [item.startTick / BAR, note.pitch]) : [];
        });
        expect(heard).toEqual([[0, 48], [0, 60], [1, 48], [1, 61], [2, 48], [2, 62]]);
    });

    it('joins the round of a loop it was played over, whichever that was', () => {
        // Half a bar goes round four times, a quarter note into its first round.
        const loop = clip(0, { lengthTick: 2 * BAR, round: BAR / 2, into: 960 });
        strike(60, 0, rolling(BAR), 250);
        const { made, verbs } = verbsOf(songWith(loop));
        expect(verbs).toMatchObject([{ kind: 'addNote', sourceId: 's', note: { tick: 960, durTick: 480, pitch: 60 } }]);
        expect(made.selectedClipIds).toEqual(['c0']);
    });

    it('puts what a count-in let sound early on the first beat', () => {
        strike(60, 0, rolling(-96), 500);
        const { verbs } = verbsOf(emptySong());
        expect(verbs[0]).toMatchObject({ source: { notes: [{ tick: 0, durTick: 960 - 96 }] } });
        expect(verbs[1]).toMatchObject({ clip: { startTick: 0, lengthTick: BAR } });
    });

    it('leaves no note behind that was struck a little before a clip ends: it is the first of the next', () => {
        // A chord on the bar line, its lowest note 10 ms early.
        press('keys', 57, 100, 0, rolling(BAR - 19));
        press('keys', 60, 100, 15, rolling(BAR + 10));
        press('keys', 64, 100, 20, rolling(BAR + 19));
        release('keys', null, 1500);
        const { verbs } = verbsOf(songWith(clip(0)));
        expect(verbs.map((verb) => verb.kind)).toEqual(['addSource', 'addClip']);
        expect(verbs[0]).toMatchObject({ source: { lengthTick: BAR, notes: [{ tick: 0, pitch: 57, durTick: 2880 - 19 }, { tick: 10, pitch: 60 }, { tick: 19, pitch: 64 }] } });
        expect(verbs[1]).toMatchObject({ clip: { startTick: BAR, lengthTick: BAR } });
    });

    it('puts a drum struck a little early on the first beat of its bar, where more come after it', () => {
        strike(36, 0, rolling(BAR - 38), 5);
        strike(42, 270, rolling(BAR + 480), 5);
        const { verbs } = verbsOf(emptySong());
        expect(verbs[0]).toMatchObject({ source: { notes: [{ tick: 0, pitch: 36, durTick: 10 }, { tick: 480, pitch: 42 }] } });
        expect(verbs[1]).toMatchObject({ clip: { startTick: BAR, lengthTick: BAR } });
    });

    it('leaves the last stroke of a phrase, a pick-up and a grace note where they were played', () => {
        const at = (song: Arrangement) => verbsOf(song).verbs.flatMap((verb) => (verb.kind === 'addNote' ? [verb.note.tick] : verb.kind === 'addSource' && verb.source.kind === 'midi' ? verb.source.notes.map((note) => BAR + note.tick) : []));
        // Short, and nothing comes after it.
        strike(36, 0, rolling(BAR - 38), 5);
        expect(at(songWith(clip(0)))).toEqual([BAR - 38]);
        // A sixteenth before the line is one.
        clear();
        strike(60, 0, rolling(BAR - 240), 400);
        expect(at(songWith(clip(0)))).toEqual([BAR - 240]);
        // The same drum comes on the beat itself.
        clear();
        strike(36, 0, rolling(BAR - 48), 5);
        strike(36, 25, rolling(BAR), 5);
        expect(at(songWith(clip(0)))).toEqual([BAR - 48, BAR]);
    });

    it('begins the next round of a loop with a note struck a little early', () => {
        // Half a bar goes round four times.
        const loop = clip(0, { lengthTick: 2 * BAR, round: BAR / 2 });
        strike(60, 0, rolling(BAR - 38), 500);
        const { verbs } = verbsOf(songWith(loop));
        expect(verbs).toMatchObject([{ kind: 'addNote', sourceId: 's', note: { tick: 0, durTick: 960 - 38, pitch: 60 } }]);
    });

    it('is nothing on a track that is not there', () => {
        strike(60, 0);
        expect(phraseEdit(emptySong(), 'gone', phrases()[0]!, IN_FOUR, 500, mint)).toMatchObject({ verbs: [], rejected: expect.any(String) });
    });
});
