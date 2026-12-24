import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeWav } from '../../core/coreSamples';
import { setSongTransportDriver, useArrangementStore, type SongTransportDriver } from '../../store/arrangementStore';
import { useImportReport } from '../../components/Dialogs/importReportStore';
import { useHistoryStore } from '../../store/historyStore';
import { dropMusic } from '../dropProject';
import { emptySong } from '../emptySong';

const BAR = 3840;
const WAV = writeWav([new Float32Array(100)], 100);
const VOICE = '<Audio duration="1" sampleRate="100" channels="1"><File path="audio/voice.wav"/></Audio>';
const project = (bpm = 60, voice = `<Clip time="0" duration="0.5" contentTimeUnit="seconds" playStart="0.25">${VOICE}</Clip>`, tempos = '') => new File([zipSync({
    'project.xml': strToU8(`<Project version="1.0"><Application name="Other" version="5"/>
        <Transport><Tempo unit="bpm" value="${bpm}"/><TimeSignature numerator="3" denominator="4"/></Transport>
        <Structure><Track id="g" name="Rhythm" contentType="tracks"><Channel id="gc" role="submix"><Volume id="gv" unit="linear" value="0.5"/></Channel>
            <Track id="a" name="My Drums"><Channel id="ac" role="regular"/></Track><Track id="b" name="Voice"><Channel id="bc" role="regular"/></Track></Track></Structure>
        <Arrangement>${tempos}<Lanes timeUnit="beats">
            <Lanes track="g"><Points unit="linear"><Target parameter="gv"/><RealPoint time="0" value="1"/><RealPoint time="4" value="0.5"/></Points></Lanes>
            <Lanes track="a"><Clips><Clip time="3" duration="3"><Notes><Note time="0" duration="1" channel="0" key="36" vel="1"/></Notes></Clip></Clips></Lanes>
            <Lanes track="b"><Clips>${voice}</Clips></Lanes>
        </Lanes><Markers timeUnit="beats"><Marker time="3" name="In"/></Markers></Arrangement></Project>`),
    'audio/voice.wav': WAV,
}) as BlobPart], 'Song.dawproject');

const song = () => useArrangementStore.getState().arrangement!;
let brought: string[] = [];
/** Why a sound cannot be brought in. */
let unread = '';

describe('a DAWproject let go on the timeline', () => {
    beforeEach(() => {
        brought = [];
        unread = '';
        useImportReport.getState().close();
        useArrangementStore.getState().setArrangement(emptySong('Synth', 'synth'));
        useHistoryStore.getState().clear();
        setSongTransportDriver({
            play: () => {}, pause: () => {},
            bringSound: async (what) => {
                const { name } = (what as { file: File }).file;
                if (unread) return unread;
                brought.push(name);
                return { id: 'src:audio:aa', kind: 'audio', name, assetId: 'aa', frames: 100, sampleRate: 100, channels: 1 };
            },
        } as Partial<SongTransportDriver> as SongTransportDriver);
    });
    afterEach(() => setSongTransportDriver(null));

    it('becomes the song when that has no clip yet, wherever it is let go', async () => {
        const { clipIds, problems } = await dropMusic([project()], BAR * 7, {});
        expect([clipIds.length, problems, brought]).toEqual([2, [], ['voice.wav']]);
        expect([song().tempoBpm, song().timeSignature]).toEqual([60, [3, 4]]);
        const [, group, drums, voice] = song().tracks;
        expect([group!.name, Math.round(group!.gainDb!), group!.voice, drums!.voice, voice!.voice]).toEqual(['Rhythm', -6, undefined, 'instrument.drums', undefined]);
        expect([drums!.into, voice!.into]).toEqual([group!.id, group!.id]);
        expect(drums!.clips).toMatchObject([{ startTick: 2880, lengthTick: 2880 }]);
        expect(voice!.clips).toMatchObject([{ startTick: 0, lengthTick: 480, sourceStart: 25 }]);
        expect(group!.automation).toMatchObject([{ points: [{ tick: 0, value: 0 }, { tick: BAR, value: -6.02 }] }]);
        expect(song().locations).toMatchObject([{ kind: 'mark', name: 'In', startTick: 2880 }]);
    });

    it('is one step of undo', async () => {
        const before = song();
        await dropMusic([project()], 0, {});
        expect(useHistoryStore.getState().entries).toHaveLength(1);
        useHistoryStore.getState().undo();
        expect([song().tracks, song().tempoBpm, song().locations ?? []]).toEqual([before.tracks, 120, []]);
    });

    it('goes into a song at the beat of the song, its sounds as long as they were', async () => {
        await dropMusic([project()], 0, {});
        useArrangementStore.getState().apply({ kind: 'setTempo', tempoBpm: 120 });
        await dropMusic([project()], BAR, {});
        const [drums, voice] = song().tracks.slice(-2);
        expect(song().tempoBpm).toBe(120);
        expect(drums!.clips).toMatchObject([{ startTick: BAR + 2880, lengthTick: 2880 }]);
        expect(voice!.clips).toMatchObject([{ startTick: BAR, lengthTick: 960 }]);
    });

    it('brings its changes of tempo, and leaves a song that has clips its own', async () => {
        const slows = '<TempoAutomation unit="bpm"><RealPoint time="0" value="60" interpolation="hold"/><RealPoint time="4" value="60" interpolation="linear"/><RealPoint time="8" value="40"/></TempoAutomation>';
        const tempos = [{ tick: 0, bpm: 60 }, { tick: BAR, bpm: 60, glide: true }, { tick: BAR * 2, bpm: 40 }];
        await dropMusic([project(60, undefined, slows)], 0, {});
        expect(song().tempos).toEqual(tempos);
        // Half a second at 60 is as long at 40.
        await dropMusic([project()], BAR * 2, {});
        expect(song().tempos).toEqual(tempos);
        expect(song().tracks.at(-1)!.clips).toMatchObject([{ startTick: BAR * 2, lengthTick: 320 }]);
        useHistoryStore.getState().undo();
        useHistoryStore.getState().undo();
        expect([song().tempoBpm, song().tempos]).toEqual([120, undefined]);
    });

    it('brings its changes of meter', async () => {
        const turns = '<TimeSignatureAutomation timeUnit="beats"><TimeSignaturePoint time="0" numerator="3" denominator="4"/><TimeSignaturePoint time="6" numerator="7" denominator="8"/></TimeSignatureAutomation>';
        const meters = [{ tick: 0, beats: 3, unit: 4 }, { tick: 6 * 960, beats: 7, unit: 8 }];
        await dropMusic([project(60, undefined, turns)], 0, {});
        expect([song().timeSignature, song().meters]).toEqual([[3, 4], meters]);
        useHistoryStore.getState().undo();
        expect([song().timeSignature, song().meters]).toEqual([[4, 4], undefined]);
    });

    it('has the sounds that followed the tempo there follow it here', async () => {
        const follows = (beats: number) => project(60, `<Clip time="0" duration="2"><Warps contentTimeUnit="seconds" timeUnit="beats">${VOICE}<Warp time="0" contentTime="0"/><Warp time="${beats}" contentTime="1"/></Warps></Clip>`);
        await dropMusic([follows(2)], 0, {});
        expect(song().sources!['src:audio:aa']).toMatchObject({ naturalBpm: 120 });
        useArrangementStore.getState().apply({ kind: 'setTempo', tempoBpm: 90 });
        const { problems } = await dropMusic([follows(2)], BAR, {});
        expect(song().tracks.at(-1)!.clips).toMatchObject([{ startTick: BAR, lengthTick: 1920 }]);
        expect(problems).toEqual([]);
        expect(useImportReport.getState().report).toBeNull();
        expect((await dropMusic([follows(3)], BAR, {})).problems).toEqual([]);
        expect(useImportReport.getState().report).toMatchObject({ name: 'Song', missing: [], lost: ['voice.wav was in the song already and plays at the pace it has there.'] });
    });

    it('names each sound that did not come, with why', async () => {
        unread = 'it is larger than 256 MiB';
        const gone = `<Clip time="0" duration="1"><Audio duration="1" sampleRate="100" channels="1"><File path="audio/gone.wav"/></Audio></Clip>`;
        const { clipIds, problems } = await dropMusic([project(60, `<Clip time="0" duration="1">${VOICE}</Clip>${gone}`)], 0, {});
        expect([clipIds.length, problems]).toEqual([1, []]);
        expect(useImportReport.getState().report).toEqual({ name: 'Song', tracks: 3, clips: 1, lost: [], missing: [{ name: 'gone.wav', why: 'Not in the file' }, { name: 'voice.wav', why: 'it is larger than 256 MiB' }] });
    });

    it('says what is no project', async () => {
        const { problems } = await dropMusic([new File(['no'], 'Song.dawproject')], 0, {});
        expect(problems).toEqual(['Song.dawproject could not go into the song: it is not a DAWproject']);
    });
});
