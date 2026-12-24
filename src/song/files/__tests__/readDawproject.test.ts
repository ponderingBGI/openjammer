import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { writeWav } from '../../../core/coreSamples';
import { readDawproject } from '../readDawproject';

/** Two seconds: four beats at 120. */
const WAV = writeWav([new Float32Array(96_000).fill(0.5)], 48_000);

/** A project another program wrote, with `lanes` on its one track. */
const project = (lanes: string, { structure = '', transport = '<Tempo unit="bpm" value="120"/>', arrangement = '' } = {}) => zipSync({
    'project.xml': strToU8(`<?xml version="1.0"?><Project version="1.0"><Application name="Other" version="5"/><Transport>${transport}</Transport>
        <Structure><Track contentType="audio notes" id="t" name="One"><Channel role="regular" id="c" destination="m"><Volume unit="decibel" value="-6" id="v"/></Channel></Track>${structure}
        <Track id="mt" name="Master"><Channel role="master" id="m"/></Track></Structure>
        <Arrangement><Lanes timeUnit="beats"><Lanes track="t">${lanes}</Lanes></Lanes>${arrangement}</Arrangement></Project>`),
    'audio/hit.wav': WAV,
});
const NOTE = '<Note time="0" duration="1" channel="0" key="60" vel="1"/>';
const HIT = '<Audio duration="2" sampleRate="48000" channels="1"><File path="audio/hit.wav"/></Audio>';

describe('a DAWproject', () => {
    const clipsOf = async (lanes: string, more = {}) => (await readDawproject(project(lanes, more))).tracks[0]?.clips;

    it('has its loop played through before it first comes round', async () => {
        const clips = await clipsOf(`<Clips><Clip time="4" duration="8" playStart="0" loopStart="1" loopEnd="3"><Notes>${NOTE}</Notes></Clip></Clips>`);
        expect(clips!.map(({ startTick, lengthTick, round, plays }) => [startTick / 960, lengthTick / 960, round && round / 960, plays.start / 960])).toEqual([[4, 3, undefined, 0], [7, 5, 2, 1]]);
    });

    it('has the clips of a clip where they are heard, as Bitwig writes a sound', async () => {
        const inner = `<Clip time="1" duration="2" playStart="0"><Warps contentTimeUnit="seconds" timeUnit="beats">${HIT}<Warp time="0" contentTime="0"/><Warp time="4" contentTime="2"/></Warps></Clip>`;
        expect(await clipsOf(`<Clips><Clip time="8" duration="4" playStart="0" loopStart="0" loopEnd="4" name="Beat"><Clips>${inner}</Clips></Clip></Clips>`))
            .toEqual([{ startTick: 9 * 960, lengthTick: 1920, name: 'Beat', plays: { sound: 'audio/hit.wav', start: 0 } }]);
    });

    it('says when a sound was stretched, a file is missing or the tempo changes', async () => {
        const warped = `<Warps contentTimeUnit="seconds" timeUnit="beats">${HIT}<Warp time="0" contentTime="0"/><Warp time="8" contentTime="2"/></Warps>`;
        const outside = '<Audio duration="2" sampleRate="48000" channels="1"><File path="/home/me/voice.wav" external="true"/></Audio>';
        const read = await readDawproject(project(`<Clips><Clip time="0" duration="8">${warped}</Clip><Clip time="8" duration="2" contentTimeUnit="seconds">${outside}</Clip></Clips>`, {
            arrangement: '<TempoAutomation unit="bpm"><Target parameter="x"/><RealPoint time="0" value="100"/><RealPoint time="8" value="140"/></TempoAutomation>',
        }));
        expect(read.tempoBpm).toBe(100);
        expect(read.lost).toEqual(['Its tempo changes on the way, and the song keeps the first.', 'voice.wav is not in the file.', 'A sound was stretched there and plays at its own speed here.']);
        expect(read.tracks[0]!.clips.map(({ startTick, lengthTick }) => [startTick, lengthTick])).toEqual([[0, 8 * 960]]);
    });

    it('takes a level in decibels, a folder that is no group, and leaves empty tracks behind', async () => {
        const structure = `<Track contentType="tracks" id="f" name="Folder"><Track id="in" name="In it"><Channel role="regular" id="c2"/></Track></Track><Track id="e" name="Empty"><Channel role="regular" id="c3"/></Track>`;
        const read = await readDawproject(project(`<Notes>${NOTE}</Notes></Lanes><Lanes track="in"><Clips><Clip time="0" duration="1"><Notes>${NOTE}</Notes></Clip></Clips>`, { structure }));
        expect(read.tracks.map(({ name, gainDb, into }) => [name, gainDb, into])).toEqual([['One', -6, undefined], ['In it', 0, undefined]]);
    });

    it('has a loop of one sound as one clip that comes round, with its level and fades', async () => {
        const gain = '<Points unit="linear"><Target expression="gain"/><RealPoint time="0" value="0.5"/></Points>';
        expect(await clipsOf(`<Clips><Clip time="4" duration="6" contentTimeUnit="seconds" playStart="0.75" loopStart="0.5" loopEnd="1.5" fadeTimeUnit="beats" fadeInTime="0.5" fadeOutTime="1" enable="false"><Lanes>${HIT}${gain}</Lanes></Clip></Clips>`))
            .toEqual([{ startTick: 3840, lengthTick: 5760, mute: true, gain: 0.5, fadeIn: 480, fadeOut: 960, round: 1920, into: 480, plays: { sound: 'audio/hit.wav', start: 0.5 } }]);
    });

    it('has a fade of the level within a fifth of a decibel, silence at the bottom of the fader', async () => {
        const [track] = (await readDawproject(project(`<Clips><Clip time="0" duration="1"><Notes>${NOTE}</Notes></Clip></Clips><Points unit="linear"><Target parameter="v"/><RealPoint time="0" value="1" interpolation="linear"/><RealPoint time="4" value="0" interpolation="linear"/></Points>`))).tracks;
        const { points, steps } = track!.level!;
        expect([steps, points[0], points.at(-1)]).toEqual([false, { tick: 0, value: 0 }, { tick: 3840, value: -60 }]);
        const at = (tick: number) => {
            const next = points.findIndex((point) => point.tick > tick);
            const [a, b] = [points[next - 1]!, points[next]!];
            return a.value + ((b.value - a.value) * (tick - a.tick)) / (b.tick - a.tick);
        };
        for (let tick = 0; tick < 3700; tick += 50) expect(Math.abs(at(tick) - 20 * Math.log10(1 - tick / 3840))).toBeLessThan(0.2);
    });

    it('plays what a twin of a clip is a twin of', async () => {
        const clips = await clipsOf(`<Clips><Clip time="0" duration="1"><Notes id="n">${NOTE}</Notes></Clip><Clip time="4" duration="1" reference="n"/></Clips>`);
        expect(clips!.map(({ startTick, plays }) => [startTick, 'notes' in plays && plays.notes.notes.length])).toEqual([[0, 1], [3840, 1]]);
    });

    it('is refused when it is something else', async () => {
        await expect(readDawproject(WAV)).rejects.toThrow('it is not a DAWproject');
        await expect(readDawproject(zipSync({ 'project.xml': strToU8('<Other/>') }))).rejects.toThrow('it is not a DAWproject');
    });
});
