import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { writeWav } from '../../../core/coreSamples';
import { outputStageRefs } from '../../automation';
import type { Arrangement, ArrangementTrack, Source } from '../../types';
import { readDawproject } from '../readDawproject';
import { writeDawproject } from '../writeDawproject';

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

describe('a song as a DAWproject', () => {
    it('comes back as it went', async () => {
        const back = await readDawproject(await writeDawproject(SONG, files));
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
        const { tracks } = await readDawproject(await writeDawproject(SONG, files));
        const { level, place } = tracks[1]!;
        expect(place).toEqual({ steps: true, points: [{ tick: 0, value: 1 }, { tick: 960, value: 0 }] });
        expect(level!.steps).toBe(false);
        for (const { tick, value } of level!.points) expect(Math.abs(value - (-60 * tick) / BAR)).toBeLessThan(0.2);
        expect(level!.points.at(-1)).toEqual({ tick: BAR, value: -60 });
    });

    it('has of clips over one another only what is heard', async () => {
        const take = (id: string, startTick: number, layerIndex: number) => ({ id, sourceId: 'riff', startTick, lengthTick: 1920, layerIndex });
        const song = { ...SONG, tracks: [track('bass', { clips: [take('a', 0, 0), take('b', 960, 1)] })] };
        const { tracks } = await readDawproject(await writeDawproject(song, files));
        expect(tracks[0]!.clips.map(({ startTick, lengthTick }) => [startTick, lengthTick])).toEqual([[0, 960], [960, 1920]]);
    });

    it('plays the sound of a track, past its group, with what it is made of silent under it', async () => {
        const stems = new Map([['bass', { bytes: WAV, frames: 96_000, sampleRate: 48_000, channels: 1 }]]);
        const { tracks } = await readDawproject(await writeDawproject(SONG, { ...files, stems }));
        expect(tracks.map(({ name, mute, gainDb, pan, into }) => [name, mute, gainDb, pan, into])).toEqual([
            ['band', false, 0, 0, undefined], ['bass', false, 0, 0, 't0'], ['bass (notes)', true, -3, -0.5, 't0'], ['drums', true, 0, 0, undefined],
        ]);
        expect(tracks[1]!.clips).toEqual([{ startTick: 0, lengthTick: BAR, name: 'bass', plays: { sound: 'audio/bass.wav', start: 0 } }]);
    });

    it('gives two sounds of one name two files', async () => {
        const twin: Source = { ...SONG.sources!.kick!, id: 'twin' };
        const song = { ...SONG, sources: { ...SONG.sources, twin }, tracks: [track('drums', { clips: [{ sourceId: 'kick', startTick: 0, lengthTick: 960 }, { sourceId: 'twin', startTick: 960, lengthTick: 960 }] })] };
        const zip = unzipSync(await writeDawproject(song, { ...files, sounds: new Map([['kick', WAV], ['twin', WAV]]) }));
        expect(Object.keys(zip)).toEqual(['metadata.xml', 'project.xml', 'audio/Kick loop.wav', 'audio/Kick loop 2.wav']);
        expect(strFromU8(zip['project.xml']!)).toContain('path="audio/Kick loop 2.wav"');
    });
});
