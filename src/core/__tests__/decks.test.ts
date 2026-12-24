/** Which edit brings a song in after what plays, and what follows from what a Decks says. */

import { describe, expect, it } from 'vitest';
import shipped from './fixtures/kinds';
import { bringing, follows, glideTo, isKept, onRows, playersIn, rowOf, tempoFor, tracksToCome, type DecksSaid, lengthAt, namesRow, SHOWN } from '../decks';
import { docFromLines, type Kind } from '../protocol';

const KINDS = new Map((shipped as unknown as Kind[]).map((kind) => [kind.id, kind]));
const plan = (patch: string[], player = 'song', { bars = 8 as number | null, sounding = [] as string[], said = undefined as DecksSaid | undefined } = {}) =>
    bringing({ kinds: KINDS, patch: docFromLines(patch), layout: docFromLines([]) }, new Set(), player, bars, new Set(sounding), () => said);

const BEAT = ['node clock ctl.transport', 'node steps note.steps', 'node kit audio.drums', 'wire steps.notes -> kit.notes', 'node song audio.player song=x', 'node out audio.out'];
const HANDS = ['node keys keys.in', 'node synth audio.voice', 'wire keys.notes -> synth.notes'];

it('gives each song let go on a Decks the next free row and its line, and leaves the rest a card', () => {
    const patch = docFromLines(['node decks audio.decks start=2', ...[1, 3, 4, 5, 6, 7].flatMap((row) => [`node p${row} audio.player`, `wire p${row}.audio -> decks.in${row}`])]);
    const song = (name: string) => ({ kind: 'audio.player', set: `song=${name} start=3` });
    expect(onRows(patch, 'decks', [song('a'), { kind: 'audio.sample', set: 'sample=k' }, song('b'), song('c')])).toEqual([
        { kind: 'audio.player', set: 'song=a start=2', into: 'decks.in2' }, { kind: 'audio.sample', set: 'sample=k' }, { kind: 'audio.player', set: 'song=b start=2', into: 'decks.in8' }, song('c'),
    ]);
});

describe('the first song after a beat', () => {
    const mixed = [...BEAT, ...HANDS, 'node m1 audio.mix', 'node m2 audio.mix', 'wire kit.audio -> m1.a', 'wire synth.audio -> m1.b', 'wire m1.audio -> m2.a', 'wire song.audio -> m2.b', 'wire m2.audio -> out.audio'];

    it('gets a Decks between the speaker and what plays by itself; hands stay beside it', () => {
        expect(plan(mixed)).toEqual({
            decks: 'decks', row: 2, made: true, cut: false,
            lines: [
                'node decks audio.decks bars=8',
                'unwire kit.audio -> out.audio', 'unwire song.audio -> out.audio',
                'wire kit.audio -> decks.in1', 'wire song.audio -> decks.in2', 'wire decks.audio -> out.audio',
                'set song.start 3',
            ],
        });
    });

    it('leaves hands beside it also where they play on a track, whose clock runs, until the track plays by itself', () => {
        const track = [...mixed.filter((line) => line !== 'wire keys.notes -> synth.notes'), 'node t timeline.track', 'wire clock.beat -> t.clock', 'wire keys.notes -> t.input', 'wire t.notes -> synth.notes'];
        const into = (sounding: string[]) => plan(track, 'song', { sounding })!.lines.filter((line) => line.endsWith('in1'));
        expect(into([])).toEqual(['wire kit.audio -> decks.in1']);
        expect(into(['t'])).toEqual(['wire kit.audio -> decks.in1', 'wire synth.audio -> decks.in1']);
        // A sample that the clock strikes goes on without a hand.
        const struck = ['node clock ctl.transport', 'node hit audio.sample', 'wire clock.beat -> hit.play', 'node song audio.player song=x', 'node m audio.mix', 'node out audio.out', 'wire hit.audio -> m.a', 'wire song.audio -> m.b', 'wire m.audio -> out.audio'];
        expect(plan(struck)!.lines).toContain('wire hit.audio -> decks.in1');
        // A phrase in bar 2 is over in bar 3, and comes again only where the song goes round.
        const song = docFromLines(['node song song ppq=960', 'node t track', 'node c clip track="t" at=3840 len=3840']);
        expect([tracksToCome(song, 0, false), tracksToCome(song, 7, false), tracksToCome(song, 8, false), tracksToCome(song, 8, true)]).toEqual([['t'], ['t'], [], ['t']]);
    });

    it('puts it before what is done to all of the sound', () => {
        const room = mixed.map((line) => (line === 'wire m2.audio -> out.audio' ? 'wire m2.audio -> room.audio' : line)).concat('node room audio.reverb', 'wire room.audio -> out.audio');
        expect(plan(room)!.lines).toContain('wire decks.audio -> room.audio');
    });

    it('takes all that plays into the first row, and no player that stands still', () => {
        const more = [...mixed.filter((line) => line !== 'wire m2.audio -> out.audio'), 'node other audio.player song=y', 'node loop audio.looper', 'node m3 audio.mix', 'node m4 audio.mix', 'wire m2.audio -> m3.a', 'wire other.audio -> m3.b', 'wire m3.audio -> m4.a', 'wire loop.audio -> m4.b', 'wire m4.audio -> out.audio'];
        const into = (sounding: string[]) => plan(more, 'song', { sounding })!.lines.filter((line) => line.endsWith('in1'));
        expect(into([])).toEqual(['wire kit.audio -> decks.in1']);
        expect(into(['other', 'loop'])).toEqual(['wire kit.audio -> decks.in1', 'wire other.audio -> decks.in1', 'wire loop.audio -> decks.in1']);
    });

    it('needs none where nothing plays by itself, or nobody can say where', () => {
        expect(plan(['node song audio.player song=x', 'node out audio.out', 'wire song.audio -> out.audio'])).toBeNull();
        expect(plan([...HANDS, 'node song audio.player song=x', 'node out audio.out', 'node m audio.mix', 'wire synth.audio -> m.a', 'wire song.audio -> m.b', 'wire m.audio -> out.audio'])).toBeNull();
        expect(plan([...BEAT, 'node out2 audio.out', 'wire kit.audio -> out.audio'])).toBeNull();
    });
});

describe('the next song', () => {
    const REST: DecksSaid = { front: 2, coming: 0, waiting: 0, progress: 0 };
    const set = [...BEAT, 'node decks audio.decks', 'wire kit.audio -> decks.in1', 'wire song.audio -> decks.in2', 'wire decks.audio -> out.audio'];

    it('is called where it is', () => {
        expect(plan(set, 'song', { bars: 16 })).toEqual({ decks: 'decks', row: 2, made: false, cut: false, lines: ['set song.start 3'] });
        expect(plan(set)!.lines).toEqual(['set decks.bars 8', 'set song.start 3']);
    });

    it('takes the next free row', () => {
        expect(plan([...set, 'node next audio.player song=y start=3'], 'next', { said: REST, bars: 16 })).toEqual({ decks: 'decks', row: 3, made: false, cut: false, lines: ['wire next.audio -> decks.in3'] });
    });

    it('takes the row of a song that is over when all are taken', () => {
        const full = [...set, 'node next audio.player song=y start=3', ...[3, 4, 5, 6, 7, 8].flatMap((n) => [`node p${n} audio.player song=x`, `wire p${n}.audio -> decks.in${n}`])];
        const taken = plan(full, 'next', { said: REST, bars: 16, sounding: ['song', 'p3'] })!;
        expect([taken.row, taken.lines]).toEqual([4, ['unwire decks.in4', 'wire p4.audio -> out.audio', 'wire next.audio -> decks.in4']]);
        expect(plan(full, 'next', { said: REST, sounding: ['song', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8'] })).toBeNull();
    });

    describe('a loop that was kept', () => {
        const LOOP = `node loop audio.player song=blob:${'a'.repeat(64)}:4_bars_128.wav repeat=1 bpm=128 first=0`;

        it('takes the place of all that plays by itself, whole on the next bar, and hands stay', () => {
            const patch = [...BEAT.filter((line) => !line.includes(' song ')), ...HANDS, LOOP, 'node m1 audio.mix', 'node m2 audio.mix', 'wire kit.audio -> m1.a', 'wire synth.audio -> m1.b', 'wire m1.audio -> m2.a', 'wire loop.audio -> m2.b', 'wire m2.audio -> out.audio'];
            expect(plan(patch, 'loop', { bars: null })).toEqual({
                decks: 'decks', row: 2, made: true, cut: true,
                lines: ['node decks audio.decks', 'unwire kit.audio -> out.audio', 'unwire loop.audio -> out.audio', 'wire kit.audio -> decks.in1', 'wire loop.audio -> decks.in2', 'wire decks.audio -> out.audio', 'set loop.start 0'],
            });
            expect(plan(patch, 'loop', { bars: 8 })).toMatchObject({ cut: false });
        });

        it('takes a row of the Decks there is, and what plays beside that goes under it', () => {
            const patch = [...set.filter((line) => line !== 'wire decks.audio -> out.audio'), LOOP, 'node bass note.steps', 'node low audio.drums', 'wire bass.notes -> low.notes', 'node m1 audio.mix', 'node m2 audio.mix', 'wire decks.audio -> m1.a', 'wire low.audio -> m1.b', 'wire m1.audio -> m2.a', 'wire loop.audio -> m2.b', 'wire m2.audio -> out.audio'];
            expect(plan(patch, 'loop', { said: REST, bars: null })).toMatchObject({
                row: 3, made: false, cut: true,
                lines: ['unwire low.audio -> out.audio', 'wire low.audio -> decks.in2', 'unwire loop.audio -> out.audio', 'wire loop.audio -> decks.in3', 'set loop.start 0'],
            });
        });

        it('is known by its name, going round', () => {
            const kept = (line: string) => isKept(docFromLines([line]), 'loop');
            expect([kept(LOOP), kept(LOOP.replace(' repeat=1', '')), kept(LOOP.replace('4_bars_128', '4_bars_128-2')), kept(LOOP.replace('4_bars_128', 'Break_128'))]).toEqual([true, false, true, false]);
        });
    });

    it('calls a row by its song, else by what sounds there, through effects and mixes', () => {
        const named = (patch: string[], row: string) => namesRow({ kinds: KINDS, patch: docFromLines(patch), layout: docFromLines([]) }, `decks.${row}`);
        const both = [...set.filter((line) => !line.endsWith('in1')), 'node bass audio.string', 'node room audio.reverb', 'node m audio.mix', 'wire kit.audio -> room.audio', 'wire room.audio -> m.a', 'wire bass.audio -> m.b', 'wire m.audio -> decks.in1'];
        expect([named(both, 'in1'), named(both, 'in2'), named(both, 'in3')]).toEqual([['kit', 'bass'], ['song'], []]);
    });

    it('knows the players of a row, through an effect too', () => {
        const patch = docFromLines([...set.filter((line) => !line.endsWith('in2')), 'node fx audio.filter', 'wire song.audio -> fx.audio', 'wire fx.audio -> decks.in2']);
        expect([playersIn(patch, 'decks', 1), playersIn(patch, 'decks', 2), playersIn(patch, 'decks', 3)]).toEqual([[], ['song'], []]);
        expect(rowOf(patch, 'song')).toEqual({ decks: 'decks', row: 2 });
    });
});

describe('what follows', () => {
    const at = (front: number, coming = 0, waiting = 0, progress = 0): DecksSaid => ({ front, coming, waiting, progress });

    it('a row that is called starts, its tempo leads from half way, and then it rests', () => {
        expect(follows(at(1), at(1, 0, 2))).toEqual({ play: 2 });
        expect(follows(at(1, 0, 2), at(1, 2, 0, 0.01))).toEqual({});
        expect(follows(at(1, 2, 0, 0.49), at(1, 2, 0, 0.5))).toEqual({ lead: 2 });
        expect(follows(at(1, 2, 0, 0.6), at(1, 2, 0, 0.7))).toEqual({});
        expect(follows(at(1, 2, 0, 0.99), at(2))).toEqual({ rests: true });
    });

    it('goes back to the old row without starting it, and rests when called off', () => {
        expect(follows(at(1, 2, 0, 0.7), at(2, 1, 0, 0.3))).toEqual({});
        expect(follows(at(2, 1, 0, 0.4), at(2, 1, 0, 0.5))).toEqual({ lead: 1 });
        expect(follows(at(1, 0, 2), at(1))).toEqual({ rests: true });
        // A cut, over before it is said that it comes.
        expect(follows(at(1), at(2))).toEqual({ play: 2, rests: true });
        expect(follows(at(1, 0, 2), at(2))).toEqual({ rests: true });
        expect(follows(at(1, 2, 0, 0.5), at(1, 2, 3, 0.51))).toEqual({ play: 3 });
    });

    it('is pulled to four lengths, and let go of at the button', () => {
        expect([-5, 1, 3, 5, 9, 14, 23, 36, 60].map((bars) => lengthAt(bars / SHOWN))).toEqual([0, 0, 4, 4, 8, 16, 32, 32, 32]);
    });

    it('goes to the tempo that is near, and slowly to one that is far', () => {
        expect(tempoFor(63, 120)).toBe(126);
        expect(tempoFor(174, 90)).toBe(87);
        expect(glideTo(126, 120, 16.4)).toEqual({ beats: 16, after: false });
        expect(glideTo(140, 120, 16)).toEqual({ beats: 34, after: true });
        expect(glideTo(120, 120, 16)).toBeNull();
    });
});
