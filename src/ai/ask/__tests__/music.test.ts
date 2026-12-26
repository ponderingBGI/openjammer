/** Music as text: what the lines write on the timeline, and that what is read back is what writes it. */

import { describe, expect, it } from 'vitest';
import { songId } from '../../../core/coreSongNotes';
import { applyVerbs } from '../../../song/verbs';
import type { Arrangement } from '../../../song/types';
import type { ChosenInSong } from '../../../song/chosen';
import { byWhen, parseMusic, planMusic, printChosen, printMusic, splitMusic, type MusicOp, type Players } from '../music';

const EMPTY: Arrangement = { name: 'Song', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] }, tracks: [] };
const kindOf = (node: string) => (node === 'drums' ? 'instrument.drums' : 'instrument.piano');
const players: Players = {
    kindOf,
    instruments: () => ['piano', 'bass'],
    whyNot: (node) => (['drums', 'piano', 'bass'].includes(node) ? null : `there is no node ${node}`), taken: (id) => id === 'piano',
    whyNoLane: (node, port, values) => (port === 'cutoff' && values.every((value) => value <= 2000) ? null : `${node}.${port} cannot be moved`),
    shared: (kind, sets) => (kind === 'audio.reverb' ? { voice: ['audio.reverb', 'mix=1', ...sets.map((pair) => pair.join('='))].join(' ') } : { refused: `${kind} is no effect` }),
    reaches: (track, node) => track.ref === 'bass' && node === 'lp',
    reach: (node) => (node === 'bass' ? { name: 'bass', low: 23, high: 72 } : undefined),
};

let ids = 0;
const plan = (text: string, song = EMPTY) => {
    const split = splitMusic(text, song);
    if ('refused' in split) return split;
    return planMusic(song, split.ops, players, (prefix) => `${prefix}-${++ids}`);
};
const write = (text: string, song = EMPTY) => {
    const made = plan(text, song);
    if ('refused' in made) throw new Error(made.refused);
    return { song: applyVerbs(song, made.verbs).next, ...made };
};
const print = (song: Arrangement, looping = false) => printMusic(song, looping, kindOf).split('\n');
const notesOf = (song: Arrangement) => Object.values(song.sources ?? {}).flatMap((source) => (source.kind === 'midi' ? source.notes.map(({ tick, durTick, pitch, vel }) => [tick, durTick, pitch, vel]) : []));

describe('music lines', () => {
    it('write a track with its notes one after another, chords, rests, lengths and loudness', () => {
        const { song } = write('track keys -> piano\nnotes keys 2.3 A2+C4:2 -:1 F#3:1/2!120 Bb3');
        expect(song.tracks).toMatchObject([{ id: 'keys', name: 'Keys', ref: 'piano' }]);
        const [clip] = song.tracks[0]!.clips;
        // One clip over whole bars, and the notes counted from its start.
        expect(clip).toMatchObject({ startTick: 3840, lengthTick: 7680 });
        expect(notesOf(song)).toEqual([[1920, 1920, 45, 96], [1920, 1920, 60, 96], [4800, 480, 54, 120], [5280, 480, 58, 96]]);
    });

    it('say of an effect the tracks share what goes there, and write no notes on it', () => {
        const song: Arrangement = { ...EMPTY, tracks: [{ id: 'room', ref: 'room', clips: [], shared: true }] };
        const sends = new Map([['room', new Map([['bass', [{ node: 'bass-send', amount: 0.25 }]], ['keys', [{ node: 'keys-send', amount: 0, by: 'wave.value' }]]])]]);
        expect(printMusic(song, false, kindOf, sends)).toContain('share room <- bass=0.25 keys=0 # wave.value turns keys, at keys-send.amount');
        expect(print(song)).toContain('# room is an effect the tracks share, and nothing goes there yet');
        expect(plan('notes room 1 C4', song)).toMatchObject({ refused: expect.stringContaining('plays no notes') });
    });

    it('put in an effect the tracks share, say how much goes there, and let that move', () => {
        const both = 'track keys -> piano\ntrack low -> bass\n';
        const made = write(`share room audio.reverb size=0.8 <- keys=0.3 low=0.1\n${both}automate room.keys 1=0 5=0.5\nset room.gain -3`);
        const room = made.song.tracks[2]!;
        expect(room).toMatchObject({ name: 'Room', shared: true, voice: 'audio.reverb mix=1 size=0.8', gainDb: -3, clips: [] });
        const to = songId(room.id!);
        expect(made.sends).toEqual([{ from: 'keys', to, amount: 0.3 }, { from: 'low', to, amount: 0.1 }]);
        expect(made.moves).toMatchObject([{ from: 'keys', to, line: { points: [{ bar: 1, value: 0 }, { bar: 5, value: 0.5 }] } }]);

        expect(plan('automate keys.Room 1=0', made.song)).toMatchObject({ moves: [{ from: 'keys', to }] });
        expect(plan('share Room <- low=0.4', made.song)).toMatchObject({ verbs: [], sends: [{ from: 'low', to, amount: 0.4 }] });
        expect(plan('del Room', made.song)).toMatchObject({ verbs: [{ kind: 'removeTrack', trackId: room.id }] });
        const refused = (line: string) => expect(plan(line, made.song));
        refused('share Room audio.reverb <- low=0.4').toMatchObject({ refused: expect.stringContaining('is there already') });
        refused('share Echo <- low=0.4').toMatchObject({ refused: expect.stringContaining('make one with its kind') });
        refused('share Echo instrument.piano <- low=0.4').toMatchObject({ refused: 'instrument.piano is no effect' });
        refused('share keys <- low=0.4').toMatchObject({ refused: expect.stringContaining('is a track that plays') });
        refused('share Room <- drums=0.4').toMatchObject({ refused: expect.stringContaining('no track drums') });
        refused('share Room <- low=3').toMatchObject({ refused: expect.stringContaining('0, nothing, to 1') });
        refused('automate Room.low 1=0 2=4').toMatchObject({ refused: expect.stringContaining('0 to 1') });
    });

    it('repeat a bar, name drums, and set tempo, meter and loop', () => {
        const { song, loop, then } = write('tempo 92\nmeter 3/4\ntrack beat -> drums\nnotes beat 1 x2 kick+hat hat:0.5 hat snare:1\nloop 1 2\nplay');
        expect(song).toMatchObject({ tempoBpm: 92, timeSignature: [3, 4], locations: [{ kind: 'loop', startTick: 0, endTick: 5760 }] });
        expect(notesOf(song).filter(([, , pitch]) => pitch === 36).map(([tick]) => tick)).toEqual([0, 2880]);
        expect([loop, then]).toEqual([true, { play: true }]);
    });

    it('changes the meter along the song, and puts what comes after it in its bars', () => {
        const { song } = write('meter 1=4/4 3=7/8 4=3/4\ntrack keys -> piano\nnotes keys 3.7 C3:1\nnotes keys 4 D3 E3 F3\nnotes keys 5.2 G3\nloop 3 4\nsection 3 3 Turn');
        expect(song.meters).toEqual([{ tick: 0, beats: 4, unit: 4 }, { tick: 7680, beats: 7, unit: 8 }, { tick: 11_040, beats: 3, unit: 4 }]);
        const placed = song.tracks[0]!.clips.flatMap((clip) => {
            const source = song.sources![clip.sourceId]!;
            return source.kind === 'midi' ? source.notes.map(({ tick, durTick }) => [clip.startTick + tick - (clip.sourceStart ?? 0), durTick]) : [];
        });
        // The last eighth of the bar of seven, the three of the next, and the second beat of the one behind it.
        expect(placed).toEqual([[10_560, 480], [11_040, 960], [12_000, 960], [12_960, 960], [14_880, 960]]);
        expect(song.locations).toMatchObject([{ kind: 'loop', startTick: 7680, endTick: 13_920 }, { kind: 'section', startTick: 7680 }]);
        const lines = print(song, true);
        for (const line of ['meter 1=4/4 3=7/8 4=3/4', 'loop 3 4', 'section 3 3 Turn']) expect(lines).toContain(line);
        // What is read back writes the same song.
        const again = write(lines.join('\n')).song;
        expect(print(again, true)).toEqual(lines);
        expect(print(write('meter 6/8', song).song)).toContain('meter 6/8');
        // The same bar twice is one bar and a times, unless the bars are not as long.
        for (const line of ['meter 5=3/4', 'meter 1=4/4 1=3/4', 'meter 1=4/4 3', 'meter 1=0/4', 'meter 1=4/4 3=7/7', 'meter 3/4 4/4']) expect(plan(line), line).toHaveProperty('refused');
    });

    it('changes the tempo along the song, and reads back as it was written', () => {
        const bar = 3840;
        const { song } = write('tempo 1=120 31=120 33=80');
        expect(song).toMatchObject({ tempoBpm: 120, tempos: [{ tick: 0, bpm: 120 }, { tick: 30 * bar, bpm: 120, glide: true }, { tick: 32 * bar, bpm: 80 }] });
        for (const line of ['tempo 1=120 31=120 33=80', 'tempo 1=90 9=90 9=140', 'tempo 1=90 5.3=100', 'tempo 1=120 5=140 5=100', 'tempo 1=60 9=120 17=120 17=90 25=70']) {
            expect(print(write(line).song)[0]).toBe(line);
        }
        expect(write('tempo 1=90 9=140 steps').song.tempos).toEqual([{ tick: 0, bpm: 90 }, { tick: 8 * bar, bpm: 140 }]);
        // The song begins at the first there is.
        expect(write('tempo 5=100 9=50').song).toMatchObject({ tempoBpm: 100, tempos: [{ tick: 0, bpm: 100 }, { tick: 4 * bar, glide: true }, { tick: 8 * bar }] });
        // Faster as a whole, one tempo again, and nothing that is no tempo.
        expect(print(write('tempo 60', song).song)[0]).toBe('tempo 1=60 31=60 33=40');
        expect(print(write('tempo 1=100', song).song)[0]).toBe('tempo 100');
        for (const line of ['tempo 1=120 3', 'tempo 1=5', 'tempo 0=120', 'tempo 90 100', 'tempo steps']) expect(plan(line), line).toHaveProperty('refused');
    });

    it('gives the song its parts, and goes from one to another by name', () => {
        const { song } = write('track beat -> drums\nnotes beat 1 x8 kick\nsection 1 4 Verse\nsection 5 8 Last Chorus');
        expect(print(song).filter((line) => line.startsWith('section'))).toEqual(['section 1 4 Verse', 'section 5 8 Last Chorus']);
        const said = (lines: string) => plan(lines, song);
        expect(said('go chorus now')).toMatchObject({ verbs: [], then: { go: 'chorus', now: true } });
        expect(said('stay')).toMatchObject({ then: { stay: true } });
        expect(said('go bridge')).toEqual({ refused: 'there is no section bridge; there are Verse, Last Chorus; make one with: section <first bar> <last bar> <Name>' });
        // Named anew over what was there, the old one ends where the new begins.
        expect(said('section 3 8 Bridge\nsection verse off')).toMatchObject({ verbs: expect.arrayContaining([expect.objectContaining({ kind: 'removeLocation' })]) });
    });

    it('are read back as the lines that write the same notes', () => {
        const { song } = write('track beat -> drums\nnotes beat 1 x2 kick snare kick snare\nnotes beat 1 x4 hat:0.5!70 hat!50\ntrack lead -> bass\nnotes lead 3.2 E2:1.5 -:0.5 G2+B2:4\nloop 1 4');
        const lines = print(song, true);
        expect(lines).toContain('loop 1 4');
        expect(lines).toContain('track beat -> drums');
        expect(lines).toContain('notes lead 3.2 E2:1.5 -:0.5 G2+B2:4');
        const again = write(lines.join('\n'));
        const sorted = (one: Arrangement) => notesOf(one).map(String).sort();
        expect(sorted(again.song)).toEqual(sorted(song));
        expect(print(again.song, true)).toEqual(lines);
    });

    it('tell bars that come again once, and each drum in a line of its own', () => {
        const { song } = write('track beat -> drums\nnotes beat 1 x7 kick+hat:0.5 hat snare+hat hat kick+hat hat snare+hat openhat\nnotes beat 8 kick:1 snare snare:0.5 snare\ntrack low -> bass\nnotes low 1 x3 A1:3 C2:5 G1:4 G1');
        expect(print(song)).toEqual([
            'tempo 120',
            'track beat -> drums',
            'notes beat 1 x7 kick:0.5 -:1.5 kick:0.5 -:1.5',
            'notes beat 8 kick',
            'notes beat 1 x7 hat:0.5 hat hat hat hat hat hat -',
            'notes beat 1 x7 - snare:0.5 -:1.5 snare:0.5 -',
            'notes beat 8.2 snare snare:0.5 snare',
            'notes beat 1 x7 -:3.5 openhat:0.5',
            'track low -> bass',
            'notes low 1 x3 A1:3 C2:5 | G1:4 | G1',
        ]);
    });

    it('read a loudness or a length that stands apart from its note', () => {
        expect(parseMusic('notes a 1 x2 C4+E4:2 !80 D4 :1')).toMatchObject({ times: 2, struck: [{ keys: [60, 64], beats: 2, vel: 80 }, { keys: [62], beats: 1 }] });
    });

    it('go into the clip that is there, and make one only for the bars that have none', () => {
        const first = write('track beat -> drums\nnotes beat 1 kick kick kick kick');
        const { song } = write('notes beat 1 -:3 snare\nnotes beat 2 crash:4', first.song);
        expect(song.tracks[0]!.clips.map(({ startTick, lengthTick }) => [startTick, lengthTick])).toEqual([[0, 3840], [3840, 3840]]);
    });

    it('clear bars of a track, or all of it, and take a track away', () => {
        const { song } = write('track beat -> drums\nnotes beat 1 x4 kick:2 snare');
        expect(notesOf(write('clear beat 2 3', song).song).map(([tick]) => tick)).toEqual([0, 1920, 11520, 13440]);
        expect(write('clear beat', song).song.tracks[0]!.clips).toEqual([]);
        expect(write('del beat', song).song.tracks).toEqual([]);
    });

    /** Eight seconds, four bars: something in seconds 1 to 3 and 5 to 6, with a breath in the first, over the noise of a room. */
    const levels: number[] = Array.from({ length: 256 }, (_, i) => (i >= 32 && i < 96 && i !== 60 ? 200 : i >= 160 && i < 192 ? 120 : 6));
    const sung = (clip = {}, peaks = levels): Arrangement => ({
        ...EMPTY,
        sources: { voice: { id: 'voice', kind: 'audio', name: 'Voice', assetId: '1', frames: 384_000, sampleRate: 48_000, channels: 1, peaks: peaks.map((level) => level.toString(16).padStart(2, '0')).join('') } },
        tracks: [{ id: 'voice', name: 'Voice', ref: 'mic', clips: [{ id: 'take', sourceId: 'voice', startTick: 0, lengthTick: 15_360, ...clip }] }],
    });

    describe('about takes', () => {
        const clips = (more: object[] = []) => [{ id: 'one', sourceId: 'voice', startTick: 0, lengthTick: 15_360 }, { id: 'two', sourceId: 'again', startTick: 0, lengthTick: 15_360, layerIndex: 1 }, ...more];
        const twice = (): Arrangement => {
            const song = sung({}, levels.map(() => 90));
            return { ...song, sources: { ...song.sources, again: { ...song.sources!.voice!, id: 'again' } }, tracks: [{ ...song.tracks[0]!, clips: clips() }] } as Arrangement;
        };
        const takes = (song: Arrangement) => print(song).filter((line) => line.includes(' take '));
        const after = (song: Arrangement, text: string) => write(text, song).song;

        it('says which is heard, and lets another be heard, all along or for some bars', () => {
            expect(takes(twice())).toEqual(['# voice has take 1 of 2 from 1 to 5, not heard: another take is', '# voice has take 2 of 2 from 1 to 5']);
            const first = after(twice(), 'take voice 1');
            expect(takes(first)).toEqual(['# voice has take 1 of 2 from 1 to 5', '# voice has take 2 of 2 from 1 to 5, not heard: another take is']);
            expect(takes(after(first, 'take voice 2'))).toEqual(takes(twice()));
            expect(takes(after(twice(), 'take voice 1 2 3'))).toEqual(['# voice has take 1 of 2 from 1 to 5, heard from 2 to 4', '# voice has take 2 of 2 from 1 to 5, heard from 1 to 2, 4 to 5']);
        });

        it('says what there is where there is no such take', () => {
            expect(plan('take voice 3', twice())).toEqual({ refused: 'voice has 2 takes, and no more' });
            expect(plan('take voice 1 8 9', twice())).toEqual({ refused: 'voice has 2 takes, and take 1 does not lie in those bars' });
            expect(plan('take voice 1', sung())).toEqual({ refused: 'voice has no takes that lie over each other: record one over what is there, with: record voice' });
        });

        it('are recorded from a bar, at once or when they press Record', () => {
            expect(plan('record voice 1 from 3', sung())).toMatchObject({ then: { record: 'voice', countIn: 1, from: 7680 } });
            expect(plan('record voice from 1 ready', sung())).toMatchObject({ then: { countIn: 0, from: 0, ready: true } });
            expect(plan('record voice', sung())).toMatchObject({ then: { record: 'voice', countIn: 0 } });
            for (const line of ['record voice 3', 'record voice from 0', 'record voice soon', 'take voice', 'take voice 0', 'take voice 1 3', 'take voice 1 4 2']) expect(typeof parseMusic(line)).toBe('string');
        });
    });

    describe('about a recording', () => {
        const said = (song: Arrangement) => print(song).find((line) => line.includes('has the recording'));

        it('say where in it something sounds, a breath left out', () => {
            expect(said(sung())).toBe('# voice has the recording take from 1 to 5; it sounds from 1.3 to 2.3, 3.3 to 4');
            expect(said(sung({ startTick: 3840 }))).toContain('it sounds from 2.3 to 3.3, 4.3 to 5');
            // What was cut in thirds ends where it ends, not a tenth of a beat after.
            const late = levels.map((level, i) => (i >= 200 ? 200 : level));
            expect(said(sung({ startTick: 481, lengthTick: 14_879, sourceStart: 12_025 }, late))).toMatch(/ to 5$/);
        });

        it('hold a quiet word in a piece without a rest for a word', () => {
            const soft = levels.map((level, i) => (i >= 64 && i < 96 ? 30 : level));
            expect(said(sung({ startTick: 0, lengthTick: 3840, sourceStart: 48_000 }, soft))).toBe('# voice has the recording take from 1 to 2');
        });

        it('say nothing more of one that sounds all along, and that nothing is in a silent one', () => {
            expect(said(sung({}, levels.map(() => 90)))).toBe('# voice has the recording take from 1 to 5');
            expect(said(sung({}, levels.map(() => 0)))).toContain(', and nothing sounds in it');
        });

        it('cut it from one beat to another, and what is left stays where it was', () => {
            const cut = write('clear voice from 1 to 1.2.5\nclear voice from 3 to 3.3', sung()).song.tracks[0]!.clips;
            expect(cut.map(({ startTick, lengthTick, sourceStart = 0 }) => [startTick, lengthTick, sourceStart])).toEqual([[1440, 6240, 36_000], [9600, 5760, 240_000]]);
            expect(write('clear voice 2 4', sung()).song.tracks[0]!.clips.map(({ startTick, lengthTick }) => [startTick, lengthTick])).toEqual([[0, 3840]]);
        });
    });

    it('take a line that was sung somewhere else, and have it sung again, in place of what was there', () => {
        const clips = (line: string) => write(line, sung()).song.tracks[0]!.clips.map(({ startTick, lengthTick, sourceStart = 0 }) => [startTick, lengthTick, sourceStart]).sort(([a], [b]) => a! - b!);
        // The second line, from 3.3 on, begins two beats sooner: over the rest that was before it.
        expect(clips('bars from 3.3 to 4 voice move 3')).toEqual([[0, 7680, 0], [7680, 1920, 240_000], [11_520, 3840, 288_000]]);
        // A copy leaves the take in one piece.
        expect(clips('bars from 1.3 to 2.3 voice copy 9')).toEqual([[0, 15_360, 0], [30_720, 3840, 48_000]]);
        expect(clips('bars from 1.3 to 2.3 copy 3.3')).toEqual([[0, 9600, 0], [9600, 3840, 48_000], [13_440, 1920, 336_000]]);
        expect(clips('bars 2 2 voice del')).toEqual([[0, 3840, 0], [7680, 7680, 192_000]]);
        expect(clips('bars from 1.3 to 2.3 voice move 1.4')).toEqual([[0, 1920, 0], [2880, 3840, 48_000], [6720, 8640, 168_000]]);
        expect(plan('bars from 7.2 to 8 voice move 1', sung())).toEqual({ refused: 'there is nothing from 7.2 to 8.1 of voice' });
        for (const wrong of ['bars from 2 to 2 voice del', 'bars from 2 voice del', 'bars from 2 to 3 voice']) expect(typeof parseMusic(wrong), wrong).toBe('string');
    });

    it('leave nothing behind of a part that is written anew', () => {
        const song = write('track lead -> piano\nnotes lead 1 x4 C4 E4 G4 E4').song;
        const anew = write('clear lead 1 4\nnotes lead 1 A4 C5', song).song;
        expect(notesOf(anew).map(([, , pitch]) => pitch)).toEqual([69, 72]);
        expect(Object.keys(anew.sources!)).toHaveLength(1);
        // Notes that another clip plays stay.
        const twice: Arrangement = { ...song, tracks: song.tracks.map((track) => ({ ...track, clips: [...track.clips, { ...track.clips[0]!, id: 'again', startTick: 8 * 3840 }] })) };
        expect(notesOf(write('clear lead 1 4', twice).song)).toHaveLength(16);
    });

    it('wait for a place in the song below an `at`, each for its own', () => {
        const split = splitMusic('at next\nset lead.gain -3\nclear lead 1 4\nat 17\ntrack lead -> piano\nbring lead\nat Chorus\ndrop lead\nat off', EMPTY);
        if ('refused' in split) throw new Error(split.refused);
        expect(byWhen(split.ops).map(({ when, ops }) => [when, ...ops.map(({ op }) => op)])).toEqual([[null], ['next', 'clear', 'level'], [17, 'track', 'bring'], ['Chorus', 'drop'], ['off']]);
        expect(parseMusic('at')).toContain('a line is one of');
        // A name comes where it is said, and not before the track it is of.
        const named = splitMusic('name lead Early\nat next\ntrack lead -> piano\nat 9\nname lead Late', EMPTY);
        if ('refused' in named) throw new Error(named.refused);
        expect(byWhen(named.ops).map(({ ops }) => ops.map((op) => ('name' in op ? op.name : op.op)))).toEqual([[], ['track', 'Early'], ['Late']]);
        // What is there is changed at once, so that is not said below; something new is not heard before its music.
        expect(splitMusic('at next\nset synth.cutoff 200\nclear lead', EMPTY)).toMatchObject({ refused: expect.stringContaining('above the line `at`') });
        expect(splitMusic('at next\nnode bell audio.synth\nset bell.cutoff 200\nwire bell.audio -> mix.in\ntrack ring -> bell', EMPTY)).toMatchObject({ rest: 'node bell audio.synth\nset bell.cutoff 200\nwire bell.audio -> mix.in' });
        // What is about the whole song cannot, and says what to write.
        const waits = (text: string) => planMusic(EMPTY, (splitMusic(text, EMPTY) as { ops: MusicOp[] }).ops, players, (prefix) => `${prefix}-${++ids}`, true);
        expect(waits('tempo 90')).toMatchObject({ refused: expect.stringContaining('tempo 1=120 17=140 steps') });
        expect(waits('loop 1 4')).toMatchObject({ refused: expect.stringContaining('before the line `at`') });
    });

    it('clear notes from one beat to another', () => {
        const { song } = write('track beat -> drums\nnotes beat 1 kick snare kick snare');
        expect(notesOf(write('clear beat from 1.2 to 1.4', song).song).map(([tick]) => tick)).toEqual([0, 2880]);
        for (const wrong of ['clear beat from 2 to 2', 'clear beat from 1.0 to 2', 'clear beat from 1', 'clear beat from 1 to x']) expect(parseMusic(wrong)).toContain('a line is one of');
    });

    it('set how loud a track is and its side, also of one the same edit makes', () => {
        const { song } = write('set beat.gain -6 # softer\ntrack beat -> drums\nset beat.pan -0.35');
        expect(song.tracks[0]).toMatchObject({ gainDb: -6, pan: -0.35 });
        expect(print(song)).toEqual(['tempo 120', 'track beat -> drums', 'set beat.gain -6', 'set beat.pan -0.35']);
        expect(write('unset beat.gain', song).song.tracks[0]!.gainDb).toBeUndefined();
        const { song: quiet } = write('set beat.mute 1\nset beat.solo 1', song);
        expect(print(quiet)).toEqual(['tempo 120', 'track beat -> drums', 'set beat.mute 1', 'set beat.solo 1', 'set beat.gain -6', 'set beat.pan -0.35']);
        expect(print(write('set beat.mute 0\nunset beat.solo', quiet).song)).toEqual(print(song));
        expect(plan('set beat.mute off', song)).toEqual({ refused: expect.stringContaining('it is 1 or 0') });
        expect(plan('set beat.gain 20', song)).toEqual({ refused: expect.stringContaining('-60 to 12 dB') });
        expect(plan('set beat.pan left', song)).toEqual({ refused: expect.stringContaining('it is one number') });
        const moved = write('automate beat.gain 1=-60 3=0', song).song;
        expect(plan('set beat.gain -3', moved)).toEqual({ refused: expect.stringContaining('automate beat.gain off') });
        expect(write('automate beat.gain off\nset beat.gain -3', moved).song.tracks[0]!.gainDb).toBe(-3);
    });

    it('leave the inputs of a node to the patch, though a track is called so', () => {
        const { song } = write('track beat -> drums\nname beat amp');
        const rest = (text: string, title?: string) => { const split = splitMusic(text, song, () => title); return 'refused' in split ? split : split.rest; };
        expect(rest('set amp.gain 2', 'Amp')).toBe('set amp.gain 2');
        expect(rest('node amp audio.gain\nset amp.gain 2')).toBe('node amp audio.gain\nset amp.gain 2');
        expect(rest('set beat.cutoff 2')).toBe('set beat.cutoff 2');
        expect(rest('set amp.gain 2')).toBe('');
    });

    it('give a track another name when its own is taken, and go on under the one said', () => {
        const { song, said } = write('track piano -> piano\nnotes piano 1 C4');
        expect(song.tracks.map(({ id }) => id)).toEqual(['piano-2']);
        expect(notesOf(song)).toHaveLength(1);
        expect(said.join(' ')).toContain('piano-2');
    });

    it('are found by a name with an underscore, which the engine would read as another', () => {
        const { song } = write('track kick_line -> drums\nnotes kick_line 1 kick\nname kick_line Kick');
        expect(song.tracks.map(({ id, name }) => [id, name])).toEqual([['kick-line', 'Kick']]);
        expect(notesOf(write('notes kick_line 2 kick', song).song)).toHaveLength(2);
    });

    it('keep thirds of a beat in time over many bars', () => {
        const { song } = write('track beat -> drums\nnotes beat 1 x16 hat:1/3 hat hat');
        const ticks = notesOf(song).map(([tick]) => tick!);
        expect(ticks.filter((tick) => tick % 960 === 0)).toHaveLength(16);
    });

    it('say what the song does then', () => {
        const { song, then, click } = write('track take -> bass\nclick on\nrecord take 2');
        expect([then, click]).toEqual([{ record: 'take', countIn: 2 }, true]);
        expect(write('play 3', song).then).toEqual({ play: true, from: 7680 });
        expect(write('stop\nclick off', song)).toMatchObject({ then: { play: false }, click: false });
        expect(write('keys on')).toMatchObject({ keys: { on: true } });
        expect(write('keys off')).toMatchObject({ keys: { on: false } });
    });

    it('move a number over the bars, on the track it belongs to, and are read back the same', () => {
        const lines = ['automate lp.cutoff 1=200 5=2000 7.3=400', 'automate beat.gain 1=-60 3=0', 'automate beat.pan 1=-1 2=1 steps'];
        const { song } = write(`${lines.join('\n')}\ntrack beat -> drums\ntrack low -> bass`);
        expect(song.tracks.map(({ automation }) => automation?.map(({ ref, interp, points }) => [ref, interp, points.map(({ tick, value }) => [tick, value])]))).toEqual([
            [['drums:output:gain', 'Linear', [[0, -60], [7680, 0]]], ['drums:output:pan', undefined, [[0, -1], [3840, 1]]]],
            [['lp.cutoff', 'Linear', [[0, 200], [15360, 2000], [24960, 400]]]],
        ]);
        expect(print(song).slice(-3).sort()).toEqual([...lines].sort());

        // Another line takes the place of the first, and off takes it away.
        const again = write('automate lp.cutoff 1=100 2=300', song).song;
        expect(again.tracks[1]!.automation).toMatchObject([{ points: [{ value: 100 }, { value: 300 }] }]);
        const off = write('automate lp.cutoff off', again);
        expect(off.song.tracks[1]!.automation).toBeUndefined();
        // Its lane closes too, and no other that is open under the track.
        expect(off.gone).toEqual([again.tracks[1]!.automation![0]!.id]);
        // What moved a node that is taken out goes too, unless another of that name comes in its place.
        expect(splitMusic('del lp', again)).toEqual({ ops: [{ op: 'automate', node: 'lp', port: 'cutoff', steps: false, points: [] }], rest: 'del lp' });
        expect(splitMusic('del lp\nnode lp audio.filter', again)).toMatchObject({ ops: [] });
        const both = write('automate lp.cutoff 1=100 2=300\nautomate beat.gain 1=-60 3=0\nautomate beat.pan off', song);
        expect([...both.lanes].map(([track]) => track)).toEqual(['low', 'beat']);
        expect(both.gone).toHaveLength(3);

        // A song with no track gets the one it belongs to, else any: a DJ's decks have none.
        const first = write('automate lp.cutoff 1=200 5=2000\nautomate eq.cutoff 1=0 2=1');
        expect(first.song.tracks).toMatchObject([{ id: 'bass', ref: 'bass', automation: [{ ref: 'lp.cutoff' }, { ref: 'eq.cutoff' }] }]);
        expect(first.said).toEqual(['What moves lp is kept on a new track bass, which plays bass.']);
        expect(write('automate eq.cutoff 1=0 2=1').song.tracks).toMatchObject([{ id: 'piano-2', name: 'Piano', ref: 'piano' }]);
        expect(planMusic(EMPTY, [{ op: 'automate', node: 'lp', port: 'cutoff', steps: false, points: [{ bar: 1, beat: 1, value: 200 }] }], { ...players, instruments: () => [] }, String)).toEqual({ refused: expect.stringContaining('no track yet') });
        expect(plan('automate lp.cutoff 1=9000', song)).toEqual({ refused: 'lp.cutoff cannot be moved' });
        expect(plan('automate beat.gain 1=20', song)).toEqual({ refused: expect.stringContaining('-60 to 12 dB') });
        expect(plan('automate lp.cutoff 0=200', song)).toEqual({ refused: expect.stringContaining('0=200 is no place and value') });
        expect(plan('automate lp.q off', song)).toEqual({ refused: 'nothing on the timeline moves lp.q' });
    });

    it('leave the patch its lines, but take away a track of the song', () => {
        const { song } = write('track beat -> drums');
        expect(splitMusic('# a comment\nnode drums instrument.drums\ndel beat\ndel osc\nset osc.freq 3', song)).toEqual({ ops: [{ op: 'del', track: 'beat' }], rest: 'node drums instrument.drums\ndel osc\nset osc.freq 3' });
    });

    describe('say what is wrong with what they wrote, and nothing of what is right', () => {
        const [keys, low] = ['track keys -> piano\n', 'track low -> bass\n'];
        const wrongIn = (plan: { said: string[] }) => plan.said.filter((one) => !one.startsWith('Written:'));

        it('and in which bars it stands now', () => {
            const said = write(`${keys}${low}chords keys 1 x4 Am\nchords keys 7 F | G\nnotes low 2 C2:4`).said;
            expect(said).toEqual(['Written: keys in bars 1 to 4, 7 to 8; low in bar 2.']);
        });

        it.each([
            ['bars that add up', `${keys}notes keys 1 | C4 D4 E4 F4 | G4:2 A4 | C5:4 |`, []],
            ['a bar begun on the way, and the last left open', `${keys}notes keys 1.4 C4 | D4:4 | E4:1`, []],
            ['a bar too long and one too short', `${keys}notes keys 1 C4:4 | D4:1.5 E4:3 | F4:3 | G4:4`, ['keys: bar 2 has 4.5 beats, bar 3 has 3 beats, and the meter 4.']],
            ['a last bar that comes again too short', `${keys}notes keys 1 x2 C4:4 | D4:3`, ['keys: bar 2 has 3 beats, and the meter 4.']],
            ['a bar of seven', `meter 7/8\n${keys}notes keys 1 C4:7 | D4:4 E4:4 |`, ['keys: bar 2 has 8 beats, and the meter 7.']],
            ['a key it does not have', `${low}notes low 1 E1:2 C6 D6 C6`, ['C6, D6 in low: the bass goes from B0 to C5.']],
            ['two tracks a semitone apart', `${keys}${low}notes keys 1 x2 A#4:4 | D4:4\nnotes low 1 x2 A3:4 | D3:4`, ['Bars 1, 3: A3 in low against Bb4 in keys for up to 4 beats.']],
            ['a passing note, and a seventh', `${keys}${low}notes keys 1 F4:0.5 E4:3.5 B4:4\nnotes low 1 E3:4 C4:4`, []],
            ['a line that ends too late', `${keys}section 1 2 Verse\nsection 3 4 Chorus\nnotes keys 2 C4:4 D4:1.5`, ['keys runs on into Chorus, 1.5 beats of bar 3.']],
            ['a line for both sections', `${keys}section 1 2 Verse\nsection 3 4 Chorus\nnotes keys 1 x3 C4:4`, []],
        ])('%s', (_, text, wrong) => expect(wrongIn(write(text))).toEqual(wrong));

        it('what was wrong before is not said again', () => {
            const { song } = write(`${keys}${low}notes keys 1 A#4:4\nnotes low 1 A3:4`);
            expect(wrongIn(write('notes keys 2 C5:4', song))).toEqual([]);
            expect(wrongIn(write('bars 1 1 keys copy 2\nbars 1 1 low copy 2', song))).toEqual(['Bar 2: A3 in low against A#4 in keys for 4 beats.']);
        });
    });

    it('a note a hand played a little early goes with the bar it was meant for', () => {
        const loose = (text: string) => write(`track keys -> piano\n${text}`).song;
        // The second bar comes 6 ticks early, and so does the third.
        const song = loose('notes keys 1 C4:3.99375 D4:4 E4:4');
        expect(notesOf(write('clear keys 2', song).song).map(([tick, , key]) => [tick, key])).toEqual([[0, 60], [7674, 64]]);
        expect(notesOf(write('bars 2 2 +12', song).song).map(([, , key]) => key)).toEqual([60, 74, 64]);
        // What only touches the line stays where it is, and so does what is played well before it.
        expect(notesOf(write('clear keys 2', loose('notes keys 1 C4:3.9 D4:0.1 E4:3 F4:4')).song).map(([, , key]) => key)).toEqual([60, 62]);
        expect(notesOf(write('clear keys 2', loose('notes keys 1 C4:3.5 D4:4')).song)).toHaveLength(2);
        // Copied to where nothing is, it begins with its clip instead of in a bar before it.
        const copied = write('bars 2 2 copy 5', song).song.tracks[0]!.clips;
        expect(copied.map(({ startTick, lengthTick }) => [startTick, lengthTick])).toEqual([[0, 11_520], [15_360, 3840]]);
    });

    describe('bar by bar', () => {
        const keys = 'track keys -> piano\n';
        const beat = 'track beat -> drums\n';
        const notes = (text: string, song = EMPTY) => print(write(text, song).song).filter((line) => /^(notes|chords) /.test(line));

        it('chords go by their names over one rhythm, each near the one before', () => {
            const { song } = write(`key D minor\n${keys}chords keys 1 1.5!78 1!66 1.5!72 | Dm9 | Bbmaj7 | F | C9sus |`);
            expect(notesOf(song).slice(0, 5)).toEqual([[0, 1440, 53, 78], [0, 1440, 57, 78], [0, 1440, 60, 78], [0, 1440, 64, 78], [1440, 960, 53, 66]]);
            // Read by their keys, over the same rhythm, and written back as they were.
            expect(print(song).at(-1)).toBe('chords keys 1 1.5!78 1!66 1.5!72 | F3+A3+C4+E4 | F3+A3+Bb3+D4 | F3+A3+C4 | F3+G3+Bb3+D4');
            expect(notesOf(write(print(song).join('\n')).song)).toEqual(notesOf(song));
            // One bar anew takes the place of what was there, near the chord before it, and leaves the rest.
            const anew = write('chords keys 2 1.5!78 1!66 1.5!72 | Gm7', song).song;
            expect(print(anew).at(-1)).toBe('chords keys 1 1.5!78 1!66 1.5!72 | F3+A3+C4+E4 | F3+G3+Bb3+D4 | F3+A3+C4 | F3+G3+Bb3+D4');
        });

        it('chords are held where no rhythm is said, share a bar, and are spelt out', () => {
            expect(notes(`${keys}chords keys 1 Dm7 G7 | C:3 - | Dm9=D3+C4+E4+F4 | Dm9!60`)).toEqual(['notes keys 1 A3+C4+D4+F4:2 G3+B3+D4+F4 | G3+C4+E4:3 -:1 | D3+C4+E4+F4:4 | D3+C4+E4+F4!60']);
            // Two in a bar are struck by one rhythm, each in its half.
            expect(notes(`${keys}chords keys 1 x2 1 1 1 -:0.5 0.5 | Dm7 G7 | C Am`)).toEqual(['chords keys 1 x2 1 1 1 -:0.5 0.5 | A3+C4+D4+F4 G3+B3+D4+F4 | G3+C4+E4 A3+C4+E4']);
            for (const [line, why] of [
                ['chords keys 1 | Dm8', 'Dm8 is no chord'], ['chords keys 1 2 3 | Dm', 'the rhythm is 5 beats long, and bar 1 has 4'],
                ['chords keys 1 | Dm:3 G:2', 'the chords of bar 1 are longer than its 4 beats'], ['chords keys 1 | Dm=D3+X4', 'behind = stand the keys'], ['chords keys 1', 'a line is one of: chords'],
            ]) expect(plan(keys + line), line).toMatchObject({ refused: expect.stringContaining(why!) });
        });

        it('drums written anew in one of two clips that play the same notes are heard in that one alone', () => {
            const { song } = write(`${beat}drums beat 1 | kick x--- hat xoxo`);
            const [clip] = song.tracks[0]!.clips;
            const twice: Arrangement = { ...song, tracks: [{ ...song.tracks[0]!, clips: [clip!, { ...clip!, id: 'again', startTick: 3840 }] }] };
            const keys = (now: Arrangement, at: number) => {
                const source = now.sources![now.tracks[0]!.clips.find(({ startTick }) => startTick === at)!.sourceId]!;
                return source.kind === 'midi' ? source.notes.map(({ pitch }) => pitch).sort() : [];
            };
            const before = keys(twice, 0);
            for (const [line, there] of [['clear beat.hat 2', [36]], ['drums beat 2 | hat x---', [36, 42]], ['drums beat 2 | snare x---', [...before, 38].sort()]] as const) {
                const { song: now } = write(line, twice);
                expect([keys(now, 0), keys(now, 3840)], line).toEqual([before, [...there]]);
            }
        });

        it('drums are a grid of the bar, and take the place of the same drums alone', () => {
            const { song } = write(`${beat}drums beat 1 x2 | kick x--xx--- snare --X---x- hat xoxo xoxo`);
            expect(notes(print(song).join('\n'))).toEqual(expect.arrayContaining(['notes beat 1 x2 hat:0.5 hat!60 hat hat!60 hat hat!60 hat hat!60', 'notes beat 1 x2 kick:0.5 -:1 kick:0.5 kick -:1.5']));
            expect(notesOf(song).filter(([, , key]) => key === 38)).toEqual([[960, 480, 38, 115], [2880, 480, 38, 96], [4800, 480, 38, 115], [6720, 480, 38, 96]]);
            const anew = write('drums beat 2 | kick x---x---x---x--- | hat ooo', song).song;
            expect(print(anew).filter((line) => !line.includes('hat') || line.includes('beat 3'))).toEqual(expect.arrayContaining([
                'notes beat 1 kick:0.5 -:1 kick:0.5 kick -:1.5 | kick:0.25 -:0.75 kick:0.25 -:0.75 kick:0.25 -:0.75 kick:0.25', 'notes beat 3 hat:1.333!60 hat!60 hat!60',
            ]));
            expect(notesOf(anew).filter(([, , key]) => key === 38)).toHaveLength(4);
            expect(plan(`${beat}drums beat 1 | kik x---`)).toMatchObject({ refused: expect.stringContaining('kik is neither a drum nor its grid') });
            expect(plan(`${beat}drums beat 1 | kick`)).toMatchObject({ refused: expect.stringContaining('a line is one of: drums') });
        });

        it('a bar is the same as another by its number, of the line or of the song', () => {
            expect(notes(`${keys}notes keys 1 C4 D4 E4 F4 | G4:4 | =1 | =2`)).toEqual(['notes keys 1 x2 C4 D4 E4 F4 | G4:4']);
            const { song } = write(`${keys}notes keys 1 C4 D4 E4 F4 | G4:3 A4:1`);
            expect(notes('notes keys 5 =1 | =2 | C5:4', song)).toEqual(['notes keys 1 C4 D4 E4 F4 | G4:3 A4:1', 'notes keys 5 C4 D4 E4 F4 | G4:3 A4:1 | C5:4']);
            expect(notes('chords keys 3 | C | =3 | =1', song)).toEqual(['notes keys 1 C4 D4 E4 F4 | G4:3 A4:1', 'notes keys 3 x2 G3+C4+E4:4', 'notes keys 5 C4 D4 E4 F4']);
            expect(notes(`${beat}drums beat 1 | kick x-x- | =1 | snare x--- | =3`)).toEqual(['notes beat 1 x2 kick - kick -', 'notes beat 3 x2 snare -:3']);
            expect(plan('notes keys 5 =4', song)).toEqual({ refused: 'there is nothing in bar 4 for =4 to be the same as' });
            expect(plan('notes keys 1 =2 | C4:4', song)).toEqual({ refused: '=2 is the same as bar 2, and that comes later in this line' });
            // Nothing is said of bars that add up, and a bar of the same takes the bar the meter has.
            expect(write('notes keys 3 =1 | C4:4 | =2', song).said).toEqual(['Written: keys in bars 3 to 5.']);
        });
    });

    describe('of a song that is played loosely', () => {
        const verse = 'key D minor\ntrack beat -> drums\ntrack keys -> piano\ntrack lead -> bass\n'
            + 'notes beat 1 x8 kick:2 kick\nnotes beat 1 x8 -:1 snare -:1 snare\nnotes beat 1 x8 hat:0.5!80 hat!55 hat!80 hat!55 hat!80 hat!55 hat!80 hat!55\n'
            + 'notes keys 1 x2 F3+A3+C4+E4:1.5 F3+A3+C4+E4:2.5 | F3+A3+A#3+D4:1.5 F3+A3+A#3+D4:2.5 | A3+C4+F4:4 | G3+A#3+D4+F4:4\n'
            + 'notes lead 1 x2 A4:0.5 G4:1 A4:0.5 C5:1 D5 | E5:3 D5:1/3 C5 A4 | A4:4 | -:2 G4:0.25 A4 C5:0.5 D5:1';
        const straight = write(verse).song;
        const loose = write('bars 1 8 swing 58\nbars 1 8 loose 8', straight).song;
        const notes = (song: Arrangement) => print(song).filter((line) => line.startsWith('notes '));

        it('reads as it is meant, with a word of how it is played', () => {
            expect(notes(write('bars 1 8 loose 8', straight).song)).toEqual(notes(straight));
            expect(print(write('bars 1 8 loose 8', straight).song).at(-1)).toMatch(/^# Played by a hand, and read straight here: beat \(loose [78]\), keys \(loose [78]\), lead \(loose [78]\)\. .* bars 3 3 beat loose [78]$/);
            // What is written straight says nothing of it, and nor does a plain swing: that is read as it lies.
            expect(print(straight).join()).not.toContain('by a hand');
            const swung = print(write('bars 1 8 swing 58', straight).song);
            expect(swung).toContain('notes beat 1 x8 hat:0.58!80 hat:0.42!55 hat:0.58!80 hat:0.42!55 hat:0.58!80 hat:0.42!55 hat:0.58!80 hat:0.42!55');
            expect(swung.at(-1)).toContain('read straight here: lead (swing 58).');
            expect(swung.at(-2)).toBe(print(straight).at(-1));
            expect(notes(loose).filter((line) => line.startsWith('notes beat'))).toEqual(notes(straight).filter((line) => line.startsWith('notes beat')));
            expect(print(loose).at(-1)).toContain('beat (swing 58 loose');
        });

        it('keeps how the rest is played when one bar is written anew', () => {
            const anew = write('clear keys 2\nnotes keys 2 G3+A#3+D4:4', loose).song;
            const kept = notesOf(loose).map(String);
            const now = notesOf(anew).map(String);
            const lost = kept.filter((note) => !now.includes(note));
            expect(lost).toHaveLength(8);
            expect(now.filter((note) => !kept.includes(note))).toEqual(['3840,3840,55,96', '3840,3840,58,96', '3840,3840,62,96']);
        });
    });

    it('are read for some bars alone', () => {
        const { song } = write('track beat -> drums\ntrack keys -> piano\nsection 1 2 Verse\nsection 3 4 Chorus\nnotes beat 1 x4 kick kick kick kick\nnotes keys 1 C4:4 | D4:4 | E4:2 F4 | G4:4\nset keys.gain -3\nautomate lp.cutoff 1=200 3=400');
        expect(printMusic(song, true, kindOf, undefined, [3, 3]).split('\n')).toEqual(['tempo 120', 'section 3 4 Chorus', 'notes beat 3 kick kick kick kick', 'notes keys 3 E4:2 F4']);
    });

    it('set the key, name the notes by it, and go up and down in it', () => {
        const { song } = write('key D minor\ntrack keys -> piano\nnotes keys 1 A#4 C#5 D5 F5');
        expect(song.key).toBe('D minor');
        expect(print(song)).toEqual(['tempo 120', 'key D minor', 'track keys -> piano', 'notes keys 1 Bb4 C#5 D5 F5']);
        expect(print(write('notes keys 2 E5 G5 A5\nbars 2 2 keys -2 steps', song).song).at(-1)).toBe('notes keys 1 Bb4 C#5 D5 F5 | C5 E5 F5');
        for (const [line, key] of [['key Bbm', 'B♭ minor'], ['key f# minor', 'F♯ minor'], ['key Eb', 'E♭ major'], ['key G mixolydian', 'G mixolydian']]) expect(write(line!).song.key, line).toBe(key);
        expect(write('key off', song).song.key).toBeUndefined();
        expect(parseMusic('key loud')).toContain('a key is like D minor');
        // Not set, it is the one the notes are in, and that is said. Too few of them say nothing.
        const found = write('track keys -> piano\nnotes keys 1 F4 A4 C5 Bb4').song;
        const up = write('bars 1 1 +1 steps', found);
        expect(print(up.song).at(-1)).toBe('notes keys 1 G4 Bb4 D5 C5');
        expect(up.said).toEqual(['The song has no key set, so the steps are those of F major, which its notes are in.']);
        expect(plan('bars 1 1 +1 step', write('track keys -> piano\nnotes keys 1 F4').song)).toEqual({ refused: expect.stringContaining('key D minor') });
    });

    it('take one drum of a track by its name', () => {
        const { song } = write('track beat -> drums\nnotes beat 1 x2 kick kick kick kick\nnotes beat 1 x2 hat:0.5 hat hat hat hat hat hat hat\nnotes beat 1 x2 snare:4');
        const of = (one: Arrangement, key: number) => notesOf(one).filter(([, , pitch]) => pitch === key).map(([tick]) => tick);
        const swung = write('bars 1 2 beat.hat swing 60', song).song;
        expect(of(swung, 42).slice(0, 4)).toEqual([0, 576, 960, 1536]);
        expect(of(swung, 36)).toEqual(of(song, 36));
        const less = write('clear beat.hat 2\nbars 1 1 beat.kick del', song).song;
        expect([of(less, 42).length, of(less, 36), of(less, 38)]).toEqual([8, [3840, 4800, 5760, 6720], [0, 3840]]);
        const more = write('bars 1 1 beat.snare copy 4', song).song;
        expect(print(more).filter((line) => line.includes('snare'))).toEqual(['notes beat 1 x2 snare:4', 'notes beat 4 snare:4']);
        expect(plan('clear beat.hut', song)).toMatchObject({ refused: expect.stringContaining('no track beat.hut') });
        // A clip that plays the notes of another changes alone, and keeps its other drums.
        const [clip] = song.tracks[0]!.clips;
        const twice = applyVerbs(song, [{ kind: 'addClip', trackId: 'beat', clip: { ...clip!, id: 'again', startTick: 7680 } }]).next;
        const apart = print(write('bars 3 4 beat.hat !40', twice).song);
        expect(apart).toContain('notes beat 1 x4 kick kick kick kick');
        expect(apart.filter((line) => line.includes('hat'))).toEqual(['notes beat 1 x2 hat:0.5 hat hat hat hat hat hat hat', 'notes beat 3 x2 hat:0.5!40 hat!40 hat!40 hat!40 hat!40 hat!40 hat!40 hat!40']);
    });

    it('take a section by its name where bars are asked for', () => {
        const { song } = write('track keys -> piano\nsection 1 2 Verse\nsection 3 4 Last Chorus\nsection 5 6 Bridge 1\nsection 7 8 Bridge 2\nnotes keys Verse x2 C4:4\nloop last chorus');
        expect(print(song, true)).toEqual(expect.arrayContaining(['loop 3 4', 'notes keys 1 x2 C4:4']));
        expect(print(write('bars Verse keys copy Chorus +12', song).song).slice(-2)).toEqual(['notes keys 1 x2 C4:4', 'notes keys 3 x2 C5:4']);
        expect(write('clear keys Verse', song).song.tracks[0]!.clips).toEqual([]);
        expect(write('play Bridge 2', song).then).toEqual({ play: true, from: 6 * 3840 });
        expect(plan('clear keys Bridge', song)).toEqual({ refused: 'line 1, clear keys Bridge: there are several of that name: Bridge 1 is bars 5 to 6, Bridge 2 is bars 7 to 8' });
        expect(plan('clear keys Outro', song)).toEqual({ refused: expect.stringContaining('there is no section Outro; there are Verse, Last Chorus') });
    });

    it('a refused line shows the lines that begin with its word, and all where there is none', () => {
        expect(parseMusic('loop 4')).toBe('a line is one of: loop <first bar> <last bar> | loop off');
        expect(parseMusic('sing 4')).toContain('track <id> -> <node> | notes');
    });

    it.each([
        ['notes beat 1 kick', 'there is no track beat'],
        ['track lead -> osc', 'there is no node osc'],
        ['track a -> drums\ntrack b -> drums', 'drums has the track a already'],
        ['track a -> drums\nnotes a 1 kik', 'kik is not a key'],
        ['track a -> drums\nnotes a 0 kick', 'a line is one of'],
        ['track a -> drums\nnotes a 1 C4:0', 'its length in beats is over 0'],
        ['track a -> drums\nnotes a 1 C4!200', '1 to 127'],
        ['click on', 'the click needs a song'],
        ['keys on drums', 'drums is no keyboard'],
        ['keys maybe', 'a line is one of'],
        ['record take', 'there is no track take'],
        ['tempo fast', 'beats a minute'],
        ['loop 4 2', 'a line is one of'],
        ['track a -> drums\nnotes a 1 x9999 kick kick kick kick', 'more than 4000 notes'],
    ])('are refused with the reason: %s', (text, why) => {
        const made = plan(text);
        expect('refused' in made && made.refused).toContain(why);
    });

    it('name a track, and with its instrument the track that was called after it', () => {
        const { song } = write('track beat -> drums');
        const named = (line: string, title: string) => splitMusic(line, { ...song, tracks: [{ ...song.tracks[0]!, id: 't', ref: 'synth', name: 'Synth' }] }, () => title);
        expect(named('name t Lead', 'Synth')).toEqual({ ops: [{ op: 'name', track: 't', name: 'Lead' }], rest: '' });
        expect(named('name t Lead # sings on top', 'Synth')).toEqual({ ops: [{ op: 'name', track: 't', name: 'Lead' }], rest: '' });
        expect(named('name synth Moon light', 'Synth')).toEqual({ ops: [{ op: 'name', track: 't', name: 'Moon light' }], rest: 'name synth Moon light' });
        expect(named('name synth Moon light', 'Bell')).toEqual({ ops: [], rest: 'name synth Moon light' });
        expect(named('name t', 'Synth')).toEqual({ ops: [], rest: 'name t' });
    });

    it('name a track in the edit that makes it, once it is there, and the new node of that id with it', () => {
        const split = (text: string) => splitMusic(text, null) as { ops: Array<{ op: string }>; rest: string };
        const made = split('name beat Loud drums\ntrack beat -> drums\nnotes beat 1 kick');
        expect(made.ops.map(({ op }) => op)).toEqual(['track', 'notes', 'name']);
        expect(made.rest).toBe('');
        expect(split('node beat instrument.drums\nname beat Loud drums\ntrack beat -> beat').rest).toBe('node beat instrument.drums\nname beat Loud drums');
        expect(write('track beat -> drums\nname beat Loud drums').song.tracks[0]!.name).toBe('Loud drums');
    });

    it('take a drum by any of its names, and a key by its number', () => {
        expect(parseMusic('notes a 1 Kick 36 C2')).toMatchObject({ struck: [{ keys: [36] }, { keys: [36] }, { keys: [36] }] });
    });
});

describe('chosen on the timeline', () => {
    const { song } = write('track lead -> piano\nnotes lead 1 C4:0.5 E4 G4!80 C5:2.5\nnotes lead 2 D4:4\ntrack low -> bass\nnotes low 1 x2 A1:4');
    const [lead, low] = song.tracks.map((track) => track.clips[0]!);
    const source = song.sources![lead!.sourceId]!;
    const riff = { noteIds: source.kind === 'midi' ? source.notes.filter(({ tick }) => tick < 3840).map(({ id }) => id!) : [] };
    const change = (line: string, chosen: ChosenInSong, on = song) => {
        const split = splitMusic(line, on);
        if ('refused' in split) throw new Error(split.refused);
        const made = planMusic(on, split.ops, { ...players, chosen }, (prefix) => `${prefix}-${++ids}`);
        if ('refused' in made) throw new Error(made.refused);
        return applyVerbs(on, made.verbs).next;
    };
    const tracks = (line: string, chosen: ChosenInSong) => print(change(line, chosen)).slice(1);

    it('notes go up, get louder or go, and what was not chosen stays', () => {
        expect(tracks('chosen +12 !+10', riff)).toEqual(['track lead -> piano', 'notes lead 1 C5:0.5!106 E5!106 G5!90 C6:2.5!106 | D4:4', 'track low -> bass', 'notes low 1 x2 A1:4']);
        expect(tracks('chosen del', riff)).toContain('notes lead 2 D4:4');
    });

    it('notes are copied and moved to another bar, at the place in the bar they had', () => {
        expect(tracks('chosen copy 5 -12', riff)).toEqual(['track lead -> piano', 'notes lead 1 C4:0.5 E4 G4!80 C5:2.5 | D4:4', 'notes lead 5 C3:0.5 E3 G3!80 C4:2.5', 'track low -> bass', 'notes low 1 x2 A1:4']);
        const late = { noteIds: riff.noteIds.slice(1, 2) };
        expect(tracks('chosen move 4', late)).toContain('notes lead 1 C4:0.5 - G4!80 C5:2.5 | D4:4 | - | -:0.5 E4');
        expect(tracks('chosen move 4.3', late)).toContain('notes lead 1 C4:0.5 - G4!80 C5:2.5 | D4:4 | - | -:2 E4:0.5');
    });

    it('a clip that is copied has notes of its own, so a second verse can change and the first does not', () => {
        const verse = change('chosen copy 3\nnotes lead 4 F4:4', { clipIds: [lead!.id!, low!.id!] });
        expect(print(verse).slice(1)).toEqual(['track lead -> piano', 'notes lead 1 C4:0.5 E4 G4!80 C5:2.5 | D4:4 | C4:0.5 E4 G4!80 C5:2.5 | D4+F4:4', 'track low -> bass', 'notes low 1 x4 A1:4']);
        expect(new Set(verse.tracks[0]!.clips.map(({ sourceId }) => sourceId)).size).toBe(2);
    });

    it('a clip that shares its notes with another is changed alone', () => {
        const twice = applyVerbs(song, [{ kind: 'addClip', trackId: 'low', clip: { ...low!, id: 'ghost', startTick: 7680 } }]).next;
        expect(print(change('chosen +12', { clipIds: ['ghost'] }, twice))).toEqual(expect.arrayContaining(['notes low 1 x2 A1:4', 'notes low 3 x2 A2:4']));
    });

    it('a clip that repeats says all it plays, is changed as a loop, and one bar of it alone', () => {
        const riffs = write('track low -> bass\nnotes low 1 A1:4').song;
        const [once] = riffs.tracks[0]!.clips;
        const loop = applyVerbs(riffs, [{ kind: 'setClipWindow', clipId: once!.id!, lengthTick: 4 * 3840, round: 3840 }]).next;
        expect(print(loop)).toContain('notes low 1 x4 A1:4');
        const up = change('chosen +12', { clipIds: [once!.id!] }, loop);
        expect(print(up)).toContain('notes low 1 x4 A2:4');
        expect(up.tracks[0]!.clips).toMatchObject([{ round: 3840 }]);
        const third = change('chosen +2', { range: { fromTick: 7680, toTick: 11520, trackIds: ['low'] } }, loop);
        expect(print(third).slice(-2)).toEqual(['notes low 1 x2 A1:4', 'notes low 3 B1:4 | A1']);
    });

    it('a stretch of time is what lies in it', () => {
        const range = { fromTick: 3840, toTick: 7680, trackIds: ['lead', 'low'] };
        expect(tracks('chosen +2', { range })).toEqual(['track lead -> piano', 'notes lead 1 C4:0.5 E4 G4!80 C5:2.5 | E4:4', 'track low -> bass', 'notes low 1 A1:4 | B1']);
    });

    it('any bars come again, or change, by the same words', () => {
        const whole = write('track lead -> piano\nnotes lead 2 C4:1 E4\nnotes lead 5 G4:4\ntrack beat -> drums\nnotes beat 1 x5 kick:4').song;
        const bars = (line: string) => print(change(line, { noteIds: [] }, whole)).filter((said) => said.startsWith('notes '));
        // A step up is for what has pitches: the drums keep their beat, unless they are named.
        expect(bars('bars 2 4 +2')).toEqual(['notes lead 2 D4 F#4', 'notes lead 5 G4:4', 'notes beat 1 x5 kick:4']);
        expect(bars('bars 1 1 beat +2')).toContain('notes beat 1 snare:4');
        // Bars that begin with a rest keep it.
        expect(bars('bars 1 2 lead copy 9')).toEqual(['notes lead 2 C4 E4', 'notes lead 5 G4:4', 'notes lead 10 C4 E4', 'notes beat 1 x5 kick:4']);
        expect(bars('bars 5 5 del')).toEqual(['notes lead 2 C4 E4', 'notes beat 1 x4 kick:4']);
        expect(plan('bars 7 8 +2', whole)).toEqual({ refused: 'there is nothing in bars 7 to 8 of any track' });
        expect(plan('bars 1 2 organ +2', whole)).toEqual({ refused: expect.stringContaining('there is no track organ') });
        expect(plan('bars 1 2 hat swing 60', whole)).toEqual({ refused: expect.stringContaining('one drum of a track is said with it: beat.hat') });
        for (const line of ['bars 1 2', 'bars 2 1 +2', 'bars 1 +2', 'bars 1 2 lead', 'bars 1 2 +2 lead']) expect(typeof parseMusic(line), line).toBe('string');
    });

    it('loose notes go onto the grid', () => {
        const loose = write('track lead -> piano\nnotes lead 1.1.04 C4:0.5 -:0.49 E4').song;
        const all = { clipIds: [loose.tracks[0]!.clips[0]!.id!] };
        expect(notesOf(change('chosen snap 1/2', all, loose)).map(([tick]) => tick)).toEqual([0, 960]);
    });

    it('straight notes swing, each ending where the next begins', () => {
        const straight = write('track lead -> piano\nnotes lead 1 C4:0.5 D4 E4 F4 G4:0.25 A4 B4 C5').song;
        const swing = (line: string) => notesOf(change(line, { noteIds: [] }, straight)).map(([tick, long]) => [tick, long]);
        expect(swing('bars 1 1 swing 60')).toEqual([[0, 576], [576, 384], [960, 576], [1536, 384], [1920, 288], [2208, 288], [2496, 192], [2688, 192]]);
        expect(swing('bars 1 1 lead swing 75% 1/4').slice(4)).toEqual([[1920, 360], [2280, 120], [2400, 360], [2760, 120]]);
        // Another swing for what swings already.
        const swung = change('bars 1 1 swing 62', { noteIds: [] }, straight);
        expect(notesOf(change('bars 1 1 snap 1/2 swing 55', { noteIds: [] }, swung)).slice(0, 4)).toEqual(notesOf(change('bars 1 1 swing 55', { noteIds: [] }, straight)).slice(0, 4));
        for (const line of ['chosen swing', 'chosen swing 50', 'chosen swing 90', 'chosen swing 60 0', 'chosen loose', 'chosen loose 0', 'chosen loose 200']) expect(typeof parseMusic(line), line).toBe('string');
    });

    it('a loose hand plays near the beat, not all as hard, and no key into itself', () => {
        const even = write('track lead -> piano\nnotes lead 1 x4 C4:0.5 C4 E4 C4').song;
        const played = notesOf(change('bars 1 4 loose 10', { noteIds: [] }, even));
        // 10 ms at 120 beats a minute are 19 ticks.
        const off = played.map(([tick], at) => Number(tick) - at * 480);
        expect(Math.max(...off.map(Math.abs))).toBeLessThanOrEqual(19);
        expect(new Set(off).size).toBeGreaterThan(6);
        expect(off[0]).toBeGreaterThanOrEqual(0);
        expect(new Set(played.map(([, , , hard]) => hard)).size).toBeGreaterThan(4);
        for (const [at, [tick, long, key]] of played.entries()) {
            const again = played.slice(at + 1).find(([, , other]) => other === key);
            if (again) expect(Number(tick) + Number(long)).toBeLessThanOrEqual(Number(again[0]));
        }
        // The same words give the same notes.
        expect(notesOf(change('bars 1 4 loose 10', { noteIds: [] }, even))).toEqual(played);
    });

    it('is told in words, and refused when there is nothing to do it to', () => {
        expect(printChosen(song, { clipIds: [lead!.id!] }, kindOf)).toBe('lead, bars 1 to 2: the clip');
        expect(printChosen(song, riff, kindOf)).toBe('notes lead 1 C4:0.5 E4 G4!80 C5:2.5');
        expect(() => change('chosen +12', { noteIds: ['gone'] })).toThrow('not there any more');
        expect(() => change('chosen +70', riff)).toThrow('past the last key');
        expect(plan('chosen +12', song)).toEqual({ refused: expect.stringContaining('nothing is chosen') });
        for (const line of ['chosen', 'chosen del +12', 'chosen copy', 'chosen up', 'chosen snap 0', 'chosen !0']) expect(typeof parseMusic(line), line).toBe('string');
    });
});
