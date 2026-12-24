import { gzipSync, strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { writeWav } from '../../../core/coreSamples';
import type { Dropped } from '../../../utils/droppedFiles';
import { folderSet } from '../../../utils/fileSet';
import { liveSetsIn } from '../liveFolders';
import { readLiveSet } from '../readLiveSet';

const BEAT = 960;
/** Two seconds: four beats at 120. */
const WAV = writeWav([new Float32Array(96_000).fill(0.5)], 48_000);

/** `<Name Value="x"/>` for each of them. */
const say = (values: Record<string, string | number | boolean>) => Object.entries(values).map(([name, value]) => `<${name} Value="${value}"/>`).join('');
const envelope = (id: number, events: string) => `<AutomationEnvelope Id="0"><EnvelopeTarget><PointeeId Value="${id}"/></EnvelopeTarget><Automation><Events>${events}</Events></Automation></AutomationEnvelope>`;
const float = (time: number, value: number, more = '') => `<FloatEvent Id="0" Time="${time}" Value="${value}" ${more}/>`;

interface Track {
    id: number;
    kind?: 'Audio' | 'Midi' | 'Group';
    group?: number;
    mixer?: string;
    clips?: string;
    slots?: Array<string | undefined>;
    lines?: string;
    devices?: string;
    out?: string;
    colour?: number;
}
const track = ({ id, kind = 'Audio', group = -1, mixer = '', clips = '', slots = [], lines = '', devices = '', out = 'Main', colour = 0 }: Track) => `<${kind}Track Id="${id}">
    <Name><EffectiveName Value="Track ${id}"/></Name>${say({ Color: colour, TrackGroupId: group })}<AutomationEnvelopes><Envelopes>${lines}</Envelopes></AutomationEnvelopes>
    <DeviceChain><AudioOutputRouting><Target Value="AudioOut/${out}"/></AudioOutputRouting>
        <Mixer>${mixer || '<Volume><Manual Value="1"/></Volume>'}</Mixer>
        <MainSequencer><ClipSlotList>${slots.map((clip) => `<ClipSlot><ClipSlot><Value>${clip ?? ''}</Value></ClipSlot></ClipSlot>`).join('')}</ClipSlotList>
            <Sample><ArrangerAutomation><Events>${clips}</Events></ArrangerAutomation></Sample></MainSequencer>
        <DeviceChain><Devices>${devices}</Devices></DeviceChain></DeviceChain></${kind}Track>`;

const clip = (kind: 'Audio' | 'Midi', time: number, long: number, loop: Record<string, string | number | boolean>, inside: string) => `<${kind}Clip Id="1" Time="${time}">${say({ CurrentStart: time, CurrentEnd: time + long })}
    <Loop>${say({ LoopStart: 0, LoopEnd: long, StartRelative: 0, LoopOn: false, ...loop })}</Loop>${inside}</${kind}Clip>`;
const ref = '<SampleRef><FileRef><RelativePath Value="Samples/Imported/hit.wav"/></FileRef><DefaultDuration Value="96000"/><DefaultSampleRate Value="48000"/></SampleRef>';
const warp = (...marks: Array<[number, number]>) => `<IsWarped Value="true"/><WarpMarkers>${marks.map(([sec, beat]) => `<WarpMarker SecTime="${sec}" BeatTime="${beat}"/>`).join('')}</WarpMarkers>`;
const note = '<Notes><KeyTracks><KeyTrack><Notes><MidiNoteEvent Time="0" Duration="0.5" Velocity="90" IsEnabled="true"/><MidiNoteEvent Time="1" Duration="1" Velocity="90" IsEnabled="false"/></Notes><MidiKey Value="36"/></KeyTrack></KeyTracks></Notes>';

const MAIN = '<Tempo><Manual Value="99"/><AutomationTarget Id="8"/></Tempo><TimeSignature><Manual Value="201"/><AutomationTarget Id="10"/></TimeSignature>';
const live = (tracks: string, { lines = envelope(8, float(-63_072_000, 120)), more = '' } = {}) => gzipSync(strToU8(`<?xml version="1.0"?><Ableton MajorVersion="5"><LiveSet><Tracks>${tracks}</Tracks>
    <MainTrack><AutomationEnvelopes><Envelopes>${lines}</Envelopes></AutomationEnvelopes><DeviceChain><Mixer>${MAIN}</Mixer></DeviceChain></MainTrack>${more}</LiveSet></Ableton>`));
const FILES = folderSet([{ path: '0/Song Project/Samples/Imported/hit.wav', file: new File([WAV.slice()], 'hit.wav') }]);
const read = (set: Uint8Array) => readLiveSet(set, FILES, '0/Song Project/');

describe('a set of Ableton Live', () => {
    it('has its groups, levels, colours, and the lines that move them', async () => {
        const mixer = (volume: number) => `${say({ SoloSink: false })}<Speaker><Manual Value="false"/></Speaker><Pan><Manual Value="-0.5"/></Pan><Volume><Manual Value="${volume}"/><AutomationTarget Id="77"/></Volume>`;
        const notes = clip('Midi', 0, 4, {}, note);
        const { tracks, tempoBpm } = await read(live(track({ id: 1, kind: 'Group', colour: 14 })
            + track({ id: 2, kind: 'Midi', group: 1, mixer: mixer(0.5), clips: notes, lines: envelope(77, float(-63_072_000, 1) + float(4, 0.0003162277571)) })
            + track({ id: 3, kind: 'Midi', clips: notes, out: 'None', devices: '<DrumGroupDevice><UserName Value="Big Kit"/></DrumGroupDevice>' })));
        expect(tracks.map(({ name, into, color, mute, instrument }) => [name, into, color, mute, instrument])).toEqual([
            ['Track 1', undefined, '#ff3636', false, undefined], ['Track 2', 't0', '#ff94a6', true, undefined],
            // One that goes nowhere only moves the effects of others.
            ['Track 3', undefined, '#ff94a6', true, 'Big Kit Drum Rack'],
        ]);
        expect([Math.round(tracks[1]!.gainDb), tracks[1]!.pan, tracks[1]!.level!.points.at(0), tracks[1]!.level!.points.at(-1)]).toEqual([0, -0.5, { tick: 0, value: 0 }, { tick: 4 * BEAT, value: -60 }]);
        // A note that was switched off stays behind.
        expect(tracks[1]!.clips).toEqual([{ startTick: 0, lengthTick: 4 * BEAT, plays: { notes: { notes: [{ tick: 0, durTick: BEAT / 2, pitch: 36, vel: 90 }], lengthTick: 4 * BEAT }, start: 0 } }]);
        expect(tempoBpm).toBe(120);
    });

    it('has a loop of a warped sound, and one at its own speed, with level and fades', async () => {
        const fades = `<Fade Value="true"/><Fades>${say({ FadeInLength: 0.01, IsDefaultFadeIn: true, FadeOutLength: 0.5, IsDefaultFadeOut: false })}</Fades>`;
        const read_ = await read(live(track({ id: 1, clips: clip('Audio', 8, 16, { LoopOn: true, LoopEnd: 8, StartRelative: 2 }, ref + warp([0, 0], [2, 8]) + fades + '<SampleVolume Value="0.5"/>') })
            + track({ id: 2, clips: clip('Audio', 0, 2, { LoopStart: 0.5, LoopEnd: 1.5 }, `${ref}<IsWarped Value="false"/>`) })));
        const sound = '0/Song Project/Samples/Imported/hit.wav';
        expect(read_.tracks[0]!.clips).toEqual([{ startTick: 8 * BEAT, lengthTick: 16 * BEAT, gain: 0.5, fadeOut: BEAT / 2, round: 8 * BEAT, into: 2 * BEAT, plays: { sound, start: 0 } }]);
        expect(read_.paces.get(sound)).toBe(240);
        expect(read_.tracks[1]!.clips).toEqual([{ startTick: 0, lengthTick: 2 * BEAT, plays: { sound, start: 0.5 } }]);
        expect(await read_.sounds.get(sound)!.read()).toEqual(WAV);
    });

    it('has a tuned clip as a sound of its own, that much shorter, stretched back to its beats', async () => {
        const octave = '<PitchCoarse Value="12"/><PitchFine Value="0"/>';
        const { tracks, sounds, paces } = await read(live(track({ id: 1, clips: clip('Audio', 0, 2, { LoopStart: 1, LoopEnd: 3 }, ref + warp([0, 0], [2, 4]) + octave) })
            // Not warped, it goes by twice as fast: a second of it is a beat.
            + track({ id: 2, clips: clip('Audio', 0, 1, { LoopStart: 1, LoopEnd: 2 }, `${ref}<IsWarped Value="false"/>${octave}`) })));
        const [id, sound] = [...sounds][0]!;
        expect([sounds.size, sound.tune]).toEqual([1, 12]);
        expect(tracks.map(({ clips }) => clips)).toEqual([[{ startTick: 0, lengthTick: 2 * BEAT, plays: { sound: id, start: 0.25 } }], [{ startTick: 0, lengthTick: BEAT, plays: { sound: id, start: 0.5 } }]]);
        expect(paces.get(id)).toBe(240);
    });

    it('has tempos and meters that change, a curve as points on the way, and its locators', async () => {
        const bent = 'CurveControl1X="0.5" CurveControl1Y="0" CurveControl2X="1" CurveControl2Y="0.5"';
        const lines = envelope(8, float(-63_072_000, 100) + float(4, 100, bent) + float(8, 140)) + envelope(10, '<EnumEvent Time="-63072000" Value="201"/><EnumEvent Time="8" Value="302"/>');
        const { tempos, meters, marks } = await read(live(track({ id: 1, kind: 'Midi', clips: clip('Midi', 0, 4, {}, note) }), { lines, more: `<Locators><Locators><Locator>${say({ Time: 4, Name: 'Drop' })}</Locator><Locator>${say({ Time: 8, Name: '' })}</Locator></Locators></Locators>` }));
        const middle = tempos!.find(({ tick }) => tick === 6 * BEAT)!;
        expect(middle.bpm).toBeGreaterThan(102);
        expect(middle.bpm).toBeLessThan(118);
        expect([tempos![0]!.bpm, tempos!.at(-1)]).toEqual([100, { tick: 8 * BEAT, bpm: 140 }]);
        expect(meters).toEqual([{ tick: 0, beats: 4, unit: 4 }, { tick: 8 * BEAT, beats: 6, unit: 8 }]);
        expect(marks).toEqual([{ tick: 4 * BEAT, name: 'Drop' }, { tick: 8 * BEAT, name: '2' }]);
    });

    it('is played scene after scene where nothing is arranged, and says so of clips it leaves behind', async () => {
        const [one, two] = [clip('Midi', 0, 4, { LoopOn: true }, note), clip('Midi', 0, 8, { LoopOn: true }, note)];
        const scenes = '<Scenes><Scene><Name Value="Verse"/></Scene><Scene><Name Value=""/></Scene><Scene><Name Value=""/></Scene></Scenes>';
        const played = await read(live(track({ id: 1, kind: 'Midi', slots: [one, undefined, one] }) + track({ id: 2, kind: 'Midi', slots: [two, undefined, undefined] }), { more: scenes }));
        expect(played.tracks.map(({ clips }) => clips.map(({ startTick, lengthTick, round }) => [startTick / BEAT, lengthTick / BEAT, round && round / BEAT]))).toEqual([[[0, 8, 4], [8, 4, undefined]], [[0, 8, undefined]]]);
        expect([played.marks, played.lost]).toEqual([[{ tick: 0, name: 'Verse' }, { tick: 8 * BEAT, name: 'Scene 3' }], []]);
        const both = await read(live(track({ id: 1, kind: 'Midi', clips: one, slots: [one] })));
        expect([both.tracks[0]!.clips.length, both.lost]).toEqual([1, ['A clip of its Session View stayed behind.']]);
    });

    it('says which sounds are missing, and is refused when it is something else', async () => {
        const { lost, tracks } = await readLiveSet(live(track({ id: 1, clips: clip('Audio', 0, 4, {}, ref + warp([0, 0], [2, 4])) })), folderSet([]));
        expect([lost, tracks]).toEqual([['hit.wav is not in the file.'], []]);
        await expect(readLiveSet(strToU8('<Ableton/>'), folderSet([]))).rejects.toThrow('it is not a set of Ableton Live');
    });
});

describe('the folder of a set', () => {
    const file = (path: string, written = 0): Dropped => ({ path, file: new File([path], path.split('/').at(-1)!, { lastModified: written }) });

    it('is its newest set, with the files beside it', async () => {
        const dropped = [file('0/Song Project/Old.als', 1), file('0/Song Project/New.als', 2), file('0/Song Project/Backup/New [1].als', 3), file('0/Song Project/Samples/hit.wav'), file('loose.wav')];
        const { sets, folders, rest } = await liveSetsIn(dropped);
        expect([sets.map(({ name }) => name), rest]).toEqual([['New.als'], [dropped[4]]]);
        const { files, home } = folders.get(sets[0]!)!;
        expect([home, files.paths.includes('0/Song Project/Samples/hit.wav')]).toEqual(['0/Song Project/', true]);
    });

    it('may be in a zip, and an example deep in a folder of sounds is none', async () => {
        const zip = (path: string) => new File([zipSync({ [path]: strToU8('set'), '__MACOSX/._x.als': strToU8('no') })], 'song.zip');
        const inside = await liveSetsIn([{ path: 'song.zip', file: zip('Song Project/Song.als') }]);
        expect([inside.sets.map(({ name }) => name), await inside.sets[0]!.text(), inside.rest]).toEqual([['Song.als'], 'set', []]);
        const pack = { path: 'pack.zip', file: zip('Pack/Extras/Examples/Song.als') };
        expect(await liveSetsIn([pack])).toMatchObject({ sets: [], rest: [pack] });
    });
});
