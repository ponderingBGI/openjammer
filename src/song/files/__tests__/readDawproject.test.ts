import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { writeWav } from '../../../core/coreSamples';
import { zipSet } from '../../../utils/fileSet';
import { readDawproject as read } from '../readDawproject';

const readDawproject = async (zip: Uint8Array) => read(await zipSet(new Blob([zip.slice()])));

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

    it('goes with the tempo where it was stretched to it, and says when a file is missing', async () => {
        const warped = `<Warps contentTimeUnit="seconds" timeUnit="beats">${HIT}<Warp time="0" contentTime="0"/><Warp time="8" contentTime="2"/></Warps>`;
        const outside = '<Audio duration="2" sampleRate="48000" channels="1"><File path="/home/me/voice.wav" external="true"/></Audio>';
        const read = await readDawproject(project(`<Clips><Clip time="0" duration="8">${warped}</Clip><Clip time="8" duration="2" contentTimeUnit="seconds">${outside}</Clip></Clips>`));
        expect([read.missing, read.lost]).toEqual([['voice.wav'], []]);
        expect([...read.paces]).toEqual([['audio/hit.wav', 240]]);
        expect(read.tracks[0]!.clips.map(({ startTick, lengthTick }) => [startTick, lengthTick])).toEqual([[0, 8 * 960]]);
    });

    it('says when it cannot follow a sound that was stretched unevenly, or at two paces', async () => {
        const warped = (...points: Array<[number, number]>) => `<Warps contentTimeUnit="seconds" timeUnit="beats">${HIT}${points.map(([time, at]) => `<Warp time="${time}" contentTime="${at}"/>`).join('')}</Warps>`;
        const bent = await readDawproject(project(`<Clips><Clip time="0" duration="4">${warped([0, 0], [1, 1], [4, 2])}</Clip></Clips>`));
        expect([bent.lost, [...bent.paces]]).toEqual([['A sound was stretched more in one place than in another there, and is evenly here.'], [['audio/hit.wav', 120]]]);
        const two = await readDawproject(project(`<Clips><Clip time="0" duration="8">${warped([0, 0], [8, 2])}</Clip><Clip time="8" duration="3">${warped([0, 0], [3, 2])}</Clip></Clips>`));
        expect([two.lost, [...two.paces]]).toEqual([['A clip plays its sound faster or slower there than most of that sound, and like the rest of it here.'], [['audio/hit.wav', 240]]]);
    });

    it('has the tempos of the song, and its sounds as long as they are there', async () => {
        const line = (points: string, unit = 'beats') => `<TempoAutomation unit="bpm" timeUnit="${unit}"><Target parameter="x"/>${points}</TempoAutomation>`;
        const point = (time: number, value: number, how = 'hold') => `<RealPoint time="${time}" value="${value}" interpolation="${how}"/>`;
        // Half a beat into bar 1, at 60: the sound goes on for three and a half seconds at 120.
        const long = '<Audio duration="4" sampleRate="48000" channels="1"><File path="audio/hit.wav"/></Audio>';
        const lanes = `<Clips><Clip time="3.5" duration="20" contentTimeUnit="seconds">${long}</Clip><Clip time="5" duration="2" contentTimeUnit="seconds" playStart="1">${long}</Clip></Clips>`;
        const jumps = await readDawproject(project(lanes, { arrangement: line(point(0, 60) + point(4, 120)) }));
        expect([jumps.tempoBpm, jumps.tempos, jumps.lost]).toEqual([60, [{ tick: 0, bpm: 60 }, { tick: 3840, bpm: 120 }], []]);
        expect(jumps.tracks[0]!.clips.map(({ startTick, lengthTick, plays }) => [startTick / 960, lengthTick / 960, Number(plays.start.toFixed(6))])).toEqual([[3.5, 7.5, 0], [5, 2, 1]]);
        // The same said in seconds, and a glide that arrives before a jump.
        expect((await readDawproject(project(lanes, { arrangement: line(point(0, 60) + point(4, 120), 'seconds') }))).tempos).toEqual(jumps.tempos);
        expect((await readDawproject(project(lanes, { arrangement: line(point(0, 60, 'linear') + point(4, 80) + point(4, 120)) }))).tempos)
            .toEqual([{ tick: 0, bpm: 60, glide: true }, { tick: 3839, bpm: 80 }, { tick: 3840, bpm: 120 }]);
        // One tempo said twice is one tempo.
        expect((await readDawproject(project(lanes, { arrangement: line(point(0, 90) + point(4, 90)) }))).tempos).toBeUndefined();
    });

    it('takes a level in decibels, a folder that is no group, and leaves empty tracks behind', async () => {
        const structure = `<Track contentType="tracks" id="f" name="Folder"><Track id="in" name="In it"><Channel role="regular" id="c2"/></Track></Track><Track id="e" name="Choir"><Channel role="regular" id="c3"/></Track><Track id="n" name="4-Audio"><Channel role="regular" id="c4"/></Track>`;
        const read = await readDawproject(project(`<Notes>${NOTE}</Notes></Lanes><Lanes track="in"><Clips><Clip time="0" duration="1"><Notes>${NOTE}</Notes></Clip></Clips>`, { structure }));
        expect(read.tracks.map(({ name, gainDb, into }) => [name, gainDb, into])).toEqual([['One', -6, undefined], ['In it', 0, undefined]]);
        // One that nobody named is not missed.
        expect(read.lost).toEqual(['Choir: nothing is on it, so it stayed behind.']);
    });

    it('has the tracks of a group whose channel is a master, on the group as Bitwig writes it or on a track in it as Reaper does', async () => {
        const master = (id: string) => `<Channel role="master" id="${id}"><Volume unit="linear" value="0.5" id="v${id}"/></Channel>`;
        const structure = `<Track contentType="tracks" id="g" name="Winds">${master('gc')}<Track id="in" name="Flute"><Channel role="regular" id="c2" destination="gc"/></Track></Track>
            <Track contentType="tracks" id="h" name="Drums"><Track id="hm" name="Drums Master">${master('hc')}</Track><Track id="kick" name="Kick"><Channel role="regular" id="c3"/></Track></Track>`;
        const clip = `<Clips><Clip time="0" duration="1"><Notes>${NOTE}</Notes></Clip></Clips>`;
        const { tracks } = await readDawproject(project(`</Lanes><Lanes track="in">${clip}</Lanes><Lanes track="kick">${clip}`, { structure }));
        expect(tracks.map(({ id, name, gainDb, into }) => [name, Number(gainDb.toFixed(1)), tracks.find((track) => track.id === into)?.name, id === into]))
            .toEqual([['Winds', -6, undefined, false], ['Flute', 0, 'Winds', false], ['Drums', -6, undefined, false], ['Kick', 0, 'Drums', false]]);
    });

    it('has meters said in seconds, as Cubase does, and marks among the lanes', async () => {
        const arrangement = '<TimeSignatureAutomation unit="seconds"><TimeSignaturePoint time="0" numerator="4" denominator="4"/><TimeSignaturePoint time="4" numerator="12" denominator="8"/></TimeSignatureAutomation>';
        const read = await readDawproject(project(`<Notes>${NOTE}</Notes></Lanes><markers timeUnit="seconds"><Marker time="2" name="Verse"/></markers><Lanes>`, { arrangement }));
        expect([read.meters, read.marks]).toEqual([[{ tick: 0, beats: 4, unit: 4 }, { tick: 8 * 960, beats: 12, unit: 8 }], [{ tick: 4 * 960, name: 'Verse' }]]);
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
