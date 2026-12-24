import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { writeWav } from '../../../core/coreSamples';
import { outputStageRefs } from '../../automation';
import { swellAt } from '../../envelope';
import type { Arrangement, ArrangementTrack, Source } from '../../types';
import { readDawproject } from '../readDawproject';
import { writeDawproject, type SongFiles } from '../writeDawproject';

const BAR = 3840;
/** Two seconds: four beats at 120. */
const WAV = writeWav([new Float32Array(96_000).fill(0.5)], 48_000);
const refs = outputStageRefs({ id: 'bass', ref: 'bass' });

const track = (id: string, more: Partial<ArrangementTrack> = {}): ArrangementTrack => ({ id, ref: id, name: id, clips: [], ...more });
const SONG: Arrangement = {
    name: 'Night & "Day"',
    tempoBpm: 120,
    ppq: 960,
    timeSignature: [3, 4],
    graph: { nodes: [], connections: [] },
    sources: {
        riff: { id: 'riff', kind: 'midi', name: 'Riff', lengthTick: BAR, notes: [{ tick: 0, durTick: 480, pitch: 40, vel: 100 }, { tick: 960, durTick: 960, pitch: 43, vel: 64 }] },
        kick: { id: 'kick', kind: 'audio', name: 'Kick/loop.wav', assetId: 'aa', frames: 96_000, sampleRate: 48_000, channels: 1 },
    },
    tracks: [
        track('band', { gainDb: -6 }),
        track('bass', {
            into: 'band', color: '#33aa77', pan: -0.5, gainDb: -3,
            clips: [{ id: 'c1', sourceId: 'riff', startTick: BAR, lengthTick: BAR * 2, round: 1920, into: 960 }],
            automation: [{ id: 'a1', ref: refs.gain, param: 0, interp: 'Linear', points: [{ tick: 0, value: 0 }, { tick: BAR, value: -60 }] }, { id: 'a2', ref: refs.pan, param: 0, points: [{ tick: 0, value: 1 }, { tick: 960, value: 0 }] }],
        }),
        track('drums', {
            mute: true,
            clips: [
                { id: 'c2', sourceId: 'kick', startTick: 0, lengthTick: 1920, sourceStart: 24_000, gain: 0.5, fadeIn: { lengthTick: 240 }, fadeOut: { lengthTick: 480 }, name: 'Low' },
                { id: 'c3', sourceId: 'kick', startTick: BAR, lengthTick: BAR * 2, round: 960 },
            ],
        }),
    ],
    locations: [{ id: 'l1', kind: 'mark', name: 'Chorus', startTick: BAR }],
};
const files = { sounds: new Map([['kick', WAV]]), version: '1' };

const read = (song: Arrangement, more: SongFiles<Uint8Array> = files) =>
    readDawproject(zipSync(Object.fromEntries(writeDawproject(song, more).map((one) => [one.path, 'words' in one ? strToU8(one.words) : one.sound]))));

describe('a song as a DAWproject', () => {
    it('comes back as it went', async () => {
        const back = await read(SONG);
        expect([back.name, back.tempoBpm, back.timeSignature, back.lost]).toEqual(['Night & "Day"', 120, [3, 4], []]);
        expect(back.marks).toEqual([{ tick: BAR, name: 'Chorus' }]);
        const [band, bass, drums] = back.tracks;
        expect([band!.gainDb, band!.clips, bass!.into]).toEqual([-6, [], band!.id]);
        expect([bass!.name, bass!.color, bass!.pan, bass!.gainDb, bass!.mute]).toEqual(['bass', '#33aa77', -0.5, -3, false]);
        const [riff] = bass!.clips;
        expect(riff).toMatchObject({ startTick: BAR, lengthTick: BAR * 2, round: 1920, into: 960, name: 'Riff' });
        expect(riff!.plays).toMatchObject({ start: 0, notes: { notes: [{ tick: 0, durTick: 480, pitch: 40, vel: 100 }, { tick: 960, durTick: 960, pitch: 43, vel: 64 }] } });
        expect(drums!.mute).toBe(true);
        expect(drums!.clips).toEqual([
            { startTick: 0, lengthTick: 1920, name: 'Low', gain: 0.5, fadeIn: 240, fadeOut: 480, plays: { sound: 'audio/Kick loop.wav', start: 0.5 } },
            { startTick: BAR, lengthTick: BAR * 2, name: 'Kick/loop.wav', round: 960, plays: { sound: 'audio/Kick loop.wav', start: 0 } },
        ]);
        expect(back.sounds.get('audio/Kick loop.wav')).toEqual(WAV);
    });

    it('keeps the lines of level and place within a fifth of a decibel', async () => {
        const { tracks } = await read(SONG);
        const { level, place } = tracks[1]!;
        expect(place).toEqual({ steps: true, points: [{ tick: 0, value: 1 }, { tick: 960, value: 0 }] });
        expect(level!.steps).toBe(false);
        for (const { tick, value } of level!.points) expect(Math.abs(value - (-60 * tick) / BAR)).toBeLessThan(0.2);
        expect(level!.points.at(-1)).toEqual({ tick: BAR, value: -60 });
    });

    it('has of clips over one another only what is heard', async () => {
        const take = (id: string, startTick: number, layerIndex: number) => ({ id, sourceId: 'riff', startTick, lengthTick: 1920, layerIndex });
        const song = { ...SONG, tracks: [track('bass', { clips: [take('a', 0, 0), take('b', 960, 1)] })] };
        const { tracks } = await read(song);
        expect(tracks[0]!.clips.map(({ startTick, lengthTick }) => [startTick, lengthTick])).toEqual([[0, 960], [960, 1920]]);
    });

    it('plays the sound of a track, past its group, with what it is made of silent under it', async () => {
        const stems = new Map([['bass', { file: WAV, frames: 96_000, sampleRate: 48_000, channels: 1 }]]);
        const { tracks } = await read(SONG, { ...files, stems });
        expect(tracks.map(({ name, mute, gainDb, pan, into }) => [name, mute, gainDb, pan, into])).toEqual([
            ['band', false, 0, 0, undefined], ['bass', false, 0, 0, 't0'], ['bass (notes)', true, -3, -0.5, 't0'], ['drums', true, 0, 0, undefined],
        ]);
        expect(tracks[1]!.clips).toEqual([{ startTick: 0, lengthTick: BAR, name: 'bass', plays: { sound: 'audio/bass.wav', start: 0 } }]);
    });

    it('gives two sounds of one name two files', async () => {
        const twin: Source = { ...SONG.sources!.kick!, id: 'twin' };
        const song = { ...SONG, sources: { ...SONG.sources, twin }, tracks: [track('drums', { clips: [{ sourceId: 'kick', startTick: 0, lengthTick: 960 }, { sourceId: 'twin', startTick: 960, lengthTick: 960 }] })] };
        const written = writeDawproject(song, { ...files, sounds: new Map([['kick', WAV], ['twin', WAV]]) });
        expect(written.map(({ path }) => path)).toEqual(['metadata.xml', 'project.xml', 'audio/Kick loop.wav', 'audio/Kick loop 2.wav']);
        expect(written[1]).toHaveProperty('words', expect.stringContaining('path="audio/Kick loop 2.wav"'));
    });

    /** The clips the project has on its tracks, as another program reads them. */
    const written = (song: Arrangement): Element[] => {
        const [, project] = writeDawproject(song, files) as [unknown, { words: string }];
        return [...new DOMParser().parseFromString(project.words, 'text/xml').querySelectorAll('Clips > Clip')];
    };
    const said = (el: Element, ...names: string[]) => names.map((name) => Number(el.getAttribute(name)));

    it('lets a sound that follows the tempo follow it there', () => {
        const kick = { ...SONG.sources!.kick!, naturalBpm: 90 } as Source;
        const clip = { sourceId: 'kick', startTick: 960, lengthTick: BAR * 2, sourceStart: 16_000, round: 1920, into: 480 };
        const [one] = written({ ...SONG, sources: { kick }, tracks: [track('drums', { clips: [clip] })] });
        // In its own beats, of which it has three in its two seconds.
        expect(said(one!, 'time', 'duration', 'playStart', 'loopStart', 'loopEnd')).toEqual([1, 8, 1, 0.5, 2.5]);
        expect([...one!.querySelectorAll('Warps[timeUnit=beats][contentTimeUnit=seconds] > Warp')].map((warp) => said(warp, 'time', 'contentTime'))).toEqual([[0, 0], [3, 2]]);
    });

    it('keeps the line of a clip\'s gain, over all of its rounds', () => {
        const envelope = [{ tick: 0, gain: 0 }, { tick: 1440, gain: 1 }, { tick: 1440, gain: 0.25 }, { tick: BAR, gain: 0.5 }];
        const clip = { sourceId: 'kick', startTick: 960, lengthTick: BAR, gain: 2, envelope };
        const lines = (more: object) => written({ ...SONG, tracks: [track('drums', { clips: [{ ...clip, ...more }] })] })
            .map((one) => [...one.querySelectorAll('RealPoint')].map((point) => said(point, 'time', 'value')));
        const points = lines({})[0]!;
        expect([points[0], points.at(-1)]).toEqual([[0, 0], [2, 1]]);
        // Straight lines between them are as good as the cube root that is straight here.
        for (const [time, value] of points.slice(0, -4)) expect(value).toBeCloseTo(2 * swellAt(envelope.slice(0, 2), time! * 1920), 6);
        const rounds = lines({ round: 960 });
        expect(rounds.map((line) => [line[0]![1], line.at(-1)![1]].map((gain) => Number(gain!.toFixed(3))))).toEqual([[0, 0.593], [0.593, 0.582], [0.582, 0.772], [0.772, 1]]);
        // Notes have it in how hard they are.
        const notes = written({ ...SONG, tracks: [track('bass', { clips: [{ ...clip, sourceId: 'riff', round: 960 }] })] });
        expect(notes.map((one) => [...one.querySelectorAll('Note')].map((note) => Math.round(said(note, 'vel')[0]! * 127)))).toEqual([[1], [59], [58], [77]]);
    });

    it('leaves out a finished song to compare with and an effect the tracks share', async () => {
        const song = { ...SONG, tracks: [track('drums'), track('Reverb', { shared: true }), track('Reference', { aside: true })] };
        expect(writeDawproject(song, files)[1]).toHaveProperty('words', expect.not.stringMatching(/Reverb|Reference/));
    });
});
