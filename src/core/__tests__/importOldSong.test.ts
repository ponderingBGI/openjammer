/**
 * The song of an old project onto the core (`importOldSong.ts`): tracks,
 * clips and their notes and sounds, locations, the tempo, automation and each
 * track's wiring, and, said one by one, what does not come.
 *
 * `two-takes.workflow.json` is written by the old app's own code
 * (`fixtures/old/songFixture.ts`); the cases after it are songs made for one
 * rule each.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import kindsJson from './fixtures/kinds.json';
import { songFixture, TAKE_ASSET, TAKE_FRAMES } from './fixtures/old/songFixture';
import { importOldProject, type ImportOptions } from '../importOld';
import { writeWav } from '../coreSamples';
import { sha256Hex } from '../coreLive';
import { docFromLines, type Kind } from '../protocol';
import { stripLines, trackStrip } from '../coreMixer';
import { laneTrouble, readPoints } from '../coreAutomation';
import type { Arrangement } from '../../song/types';

const KINDS = new Map((kindsJson as unknown as Kind[]).map((kind) => [kind.id, kind]));
const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures/old', name), 'utf8');

/** One second of a tone, as the take's bytes. */
function take(): Uint8Array {
    const samples = new Float32Array(TAKE_FRAMES);
    for (let i = 0; i < samples.length; i++) samples[i] = 0.5 * Math.sin((2 * Math.PI * 330 * i) / 48_000);
    return writeWav([samples], 48_000);
}
const sound: ImportOptions['sound'] = async (source) => (source.assetId === TAKE_ASSET ? { name: 'take-1.wav', bytes: take() } : null);

/** A workflow file with nothing on its canvas and this song. */
function withSong(song: Partial<Arrangement> & Record<string, unknown>): unknown {
    return {
        version: '1.1.0',
        name: 'Song only',
        nodes: [],
        connections: [],
        arrangement: { name: 'A song', schemaVersion: 2, tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] }, tracks: [], ...song },
    };
}

/** A track that plays a voice into the song's speaker, with one clip of two notes. */
const voiced = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    name: id,
    ref: `${id}-voice`,
    clips: [{ id: `${id}-c`, sourceId: `src:midi:${id}`, startTick: 0, lengthTick: 3840 }],
    ...extra,
});
const riff = (id: string) => ({ id: `src:midi:${id}`, kind: 'midi' as const, name: id, notes: [{ id: `${id}.n0`, tick: 0, durTick: 480, pitch: 60, vel: 100 }, { id: `${id}.n1`, tick: 960, durTick: 480, pitch: 64, vel: 100 }], lengthTick: 3840 });

describe('the song fixture', () => {
    it('is what the old app\'s own code writes', () => {
        expect(JSON.parse(fixture('two-takes.workflow.json'))).toEqual(JSON.parse(JSON.stringify(songFixture())));
    });
});

describe('an old song onto the core', () => {
    it('carries tracks, notes, clips, a sound with its gain and fades, locations, the tempo and both lanes', async () => {
        const made = await importOldProject(fixture('two-takes.workflow.json'), KINDS, { sound });
        const patch = docFromLines(made.patch);
        const song = docFromLines(made.song);
        const hash = await sha256Hex(take());
        expect(made.report.dropped).toEqual([]);
        expect(made.report.song).toEqual({
            name: 'Two takes',
            tracks: [{ id: 'keys', name: 'Keys', plays: 'epiano2' }, { id: 'vox', name: 'Vox' }],
            clips: 3, notes: 8, sounds: 1, locations: 2, lanes: 2,
            tempo: '92 BPM in 3/4', transport: 'transport', transportMade: true, joined: false,
        });

        // The song: its header, the two tracks in order, with colour and mix.
        expect(song.nodes.get('song')).toEqual({ kind: 'song', sets: new Map([['name', '"Two takes"'], ['ppq', '960']]) });
        expect(song.nodes.get('keys')?.sets).toEqual(new Map([['name', '"Keys"'], ['colour', '0.7843137,0.3333333,0.2392157,1'], ['order', '0'], ['gain', '0.7079458'], ['pan', '-0.2']]));
        expect(song.nodes.get('vox')?.sets.get('order')).toBe('1');
        expect(song.nodes.get('vox')?.sets.get('pan')).toBe('0.3');
        // The notes of the riff, and its two clips.
        const notes = [...song.nodes.values()].filter((n) => n.kind === 'note');
        expect(notes.map((n) => n.sets.get('key'))).toEqual(['60', '64', '67', '72', '67', '64', '62', '59']);
        expect(song.nodes.get('riff.n3')?.sets).toEqual(new Map([['of', '"src_3amidi_3ariff"'], ['at', '2160'], ['len', '600'], ['key', '72'], ['vel', '93']]));
        expect(song.nodes.get('keys-b')?.sets.get('at')).toBe('5760');
        // The take: its bytes a blob beside the patch, its clip at its gain and fades.
        const sourceName = `src_3aaudio_3a${hash}`;
        expect(song.nodes.get(sourceName)?.sets.get('sound')).toBe(`blob:${hash}:take-1.wav`);
        expect(song.nodes.get(sourceName)?.sets.get('frames')).toBe(String(TAKE_FRAMES));
        expect(made.blobs.map((b) => b.hash)).toEqual([hash]);
        expect(song.nodes.get('vox-take')?.sets).toEqual(new Map([
            ['track', '"vox"'], ['source', `"${sourceName}"`], ['at', '2880'], ['len', '1440'], ['name', '"Take 1"'],
            ['gain', '0.8'], ['fade_in', '240'], ['fade_in_curve', '"constantPower"'], ['fade_out', '480'],
        ]));
        // The mark and the loop.
        expect(song.nodes.get('verse')?.sets).toEqual(new Map([['type', '"mark"'], ['at', '2880'], ['name', '"Verse"']]));
        expect(song.nodes.get('loop')?.sets).toEqual(new Map([['type', '"loop"'], ['at', '0'], ['end', '5760'], ['name', '"Loop"']]));
        // The lanes: the track's gain as it was, the filter's frequency as the filter's cutoff.
        expect(song.nodes.get('keys-gain')?.sets).toEqual(new Map([['track', '"keys"'], ['target', '"gain"'], ['interp', '"Linear"'], ['points', '"0:-6 5760:0"']]));
        expect(song.nodes.get('keys-sweep')?.sets.get('target')).toBe('"filter.cutoff"');
        expect(song.nodes.get('keys-sweep')?.sets.get('points')).toBe('"0:400 11520:4000"');

        // The patch: the transport at the song's tempo and meter, held until played.
        expect(patch.nodes.get('transport')).toEqual({ kind: 'ctl.transport', sets: new Map([['autoplay', '0'], ['bpm', '92'], ['per_bar', '3'], ['unit', '4']]) });
        // Keys: its node's notes into its electric piano, through the filter, into its strip.
        expect(patch.nodes.get('keys')?.kind).toBe('timeline.track');
        expect(patch.wires.get('keys.clock')).toBe('transport.beat');
        expect(patch.wires.get('epiano2.notes')).toBe('keys.notes');
        expect(patch.wires.get('filter.audio')).toBe('epiano2.audio');
        expect(patch.wires.get('keys-pan.audio')).toBe('filter.audio');
        expect(patch.wires.get('keys-out.audio')).toBe('keys-pan.audio');
        expect(patch.wires.get('keys-out.volume')).toBe('keys.gain');
        expect(patch.wires.get('keys-out.mute')).toBe('keys.muted');
        expect(patch.wires.get('keys-pan.pan')).toBe('keys.pan');
        // Vox: its sound from its node, through its strip; the microphone is said, not opened.
        expect(patch.wires.get('vox-pan.audio')).toBe('vox.audio');
        expect(patch.wires.get('vox-out.volume')).toBe('vox.gain');
        expect([...patch.nodes.values()].some((n) => n.kind === 'audio.in')).toBe(false);
        expect(made.report.lost.map((l) => l.where)).toEqual(['song: vox-mic']);
        // Every node the import made beyond the old ones is said, with why.
        expect(made.report.added.map((a) => a.id).sort()).toEqual(['keys', 'keys-out', 'keys-pan', 'transport', 'vox', 'vox-out', 'vox-pan']);
        expect(made.report.carried.length).toBe(patch.nodes.size - made.report.added.length);
        // The mixer sees both strips as made: a fader or a lane of the gain (`mixLanesChanged`) adds none.
        for (const track of ['keys', 'vox']) expect(stripLines(patch, track, new Set(), KINDS).lines).toEqual([]);
        // Every lane's points read back as the engine reads them.
        for (const lane of [...song.nodes.values()].filter((n) => n.kind === 'automation')) expect(readPoints(JSON.parse(lane.sets.get('points')!))).not.toBeNull();
        // The canvas comes as before, beside it.
        expect(patch.wires.get('out.audio')).toBe('epiano.audio');
    });

    it('a sound this computer has no copy of is said, with its clips, and the rest comes', async () => {
        const made = await importOldProject(fixture('two-takes.workflow.json'), KINDS);
        const song = docFromLines(made.song);
        expect([...song.nodes.values()].filter((n) => n.kind === 'audio')).toEqual([]);
        expect(song.nodes.has('vox-take')).toBe(false);
        expect(song.nodes.has('vox')).toBe(true);
        expect(made.blobs).toEqual([]);
        const lost = made.report.lost.map((l) => `${l.where}: ${l.what}`);
        expect(lost).toEqual(expect.arrayContaining([
            expect.stringMatching(/^song: sound "Take 1": the old app kept recorded sound in its engine, not in the file/),
            expect.stringMatching(/^song: track "Vox": 1 clip whose source is not carried \(see above\): not carried$/),
        ]));
        expect(made.report.song?.sounds).toBe(0);
        expect(made.report.song?.clips).toBe(2);
    });

    it('the three rigs and the patch with everything still import as they did, with no song', async () => {
        for (const name of ['jam-pro.workflow.json', 'sound-some.project.openjammer', 'everything.workflow.json', 'everything.project.openjammer']) {
            const made = await importOldProject(fixture(name), KINDS);
            expect(made.song, name).toEqual([]);
            expect(made.report.song, name).toBeUndefined();
            expect(made.report.added.filter((a) => a.kind === 'timeline.track'), name).toEqual([]);
        }
    });
});

describe('joining the song beside the patch', () => {
    const there = docFromLines([
        'node mine song name="Mine" ppq=960',
        'node keys track name="Keys" order=0',
        'node a track name="A" order=3',
        'node l0 location type="loop" at=0 end=960',
    ]);

    it('comes after its tracks under names it does not use, on its transport, and says what differs', async () => {
        const made = await importOldProject(withSong({ name: 'Old', tempoBpm: 100, sources: { 'src:midi:keys': riff('keys') }, graph: { nodes: [{ ref: 'keys-voice', type: 'keys' }, { ref: 'out', type: 'speaker' }], connections: [{ from: 'keys-voice', to: 'out' }] }, tracks: [voiced('keys', { name: 'Keys' })], locations: [{ id: 'l0', name: 'Loop', kind: 'loop', startTick: 0, endTick: 3840 }, { id: 'm', name: 'Mark', kind: 'mark', startTick: 960 }] }), KINDS, {
            song: there,
            transport: { id: 'clock', bpm: 120, perBar: 4, unit: 4 },
            taken: new Set(['clock']),
        });
        const song = docFromLines(made.song);
        // No second header; the track after the song's last one, under a name it does not use.
        expect([...song.nodes.values()].some((n) => n.kind === 'song')).toBe(false);
        expect(song.nodes.get('keys-2')?.sets.get('order')).toBe('4');
        expect(song.nodes.get('keys-2_7e2')?.kind ?? song.nodes.get('keys-c')?.kind).toBe('clip');
        // The mark comes; a second loop does not, and says why.
        expect(song.nodes.get('m')?.kind).toBe('location');
        expect([...song.nodes.values()].filter((n) => n.kind === 'location' && n.sets.get('type') === '"loop"')).toEqual([]);
        const lost = made.report.lost.map((l) => `${l.where}: ${l.what}`);
        expect(lost).toEqual(expect.arrayContaining([
            expect.stringMatching(/^song: loop "Loop": the song beside the patch has a loop already/),
            expect.stringMatching(/^the song's tempo: 100 BPM in 4\/4 in the old song; the patch's transport clock keeps 120 BPM in 4\/4/),
            expect.stringMatching(/^the song's name: "Old": its tracks went into the song beside the patch/),
        ]));
        // Its node plays on the patch's transport; none is made.
        const patch = docFromLines(made.patch);
        expect(patch.wires.get('keys-2.clock')).toBe('clock.beat');
        expect([...patch.nodes.values()].some((n) => n.kind === 'ctl.transport')).toBe(false);
        expect(made.report.song).toMatchObject({ joined: true, transportMade: false, transport: 'clock' });
    });

    it('a song that counts ticks otherwise is not carried at all, and says why', async () => {
        const made = await importOldProject(withSong({ ppq: 480, sources: { 'src:midi:keys': riff('keys') }, graph: { nodes: [{ ref: 'keys-voice', type: 'keys' }], connections: [] }, tracks: [voiced('keys')] }), KINDS, { song: there });
        expect(made.song).toEqual([]);
        expect(made.report.song).toBeUndefined();
        expect(made.report.lost).toEqual([{ where: 'the song', what: expect.stringMatching(/counts 480 ticks a beat and the song beside this patch counts 960; nothing of it was carried/) }]);
        // Nor its graph's nodes: nothing of it at all.
        expect(made.patch).toEqual([]);
    });
});

describe('what a song cannot hold is said', () => {
    it('a lane of a parameter with no input in the same units, and one of a wired input', async () => {
        const made = await importOldProject(withSong({
            sources: { 'src:midi:a': riff('a') },
            graph: {
                nodes: [{ ref: 'a-voice', type: 'keys' }, { ref: 'lp', type: 'effect', data: { effectType: 'filter' } }, { ref: 'out', type: 'speaker' }],
                connections: [{ from: 'a-voice', to: 'lp' }, { from: 'lp', to: 'out' }],
            },
            tracks: [voiced('a', {
                automation: [
                    { id: 'type', ref: 'lp', param: 0, points: [{ tick: 0, value: 2 }] },
                    { id: 'gain', ref: 'lp', param: 3, points: [{ tick: 0, value: 6 }] },
                    { id: 'gone', ref: 'nothing', param: 0, points: [{ tick: 0, value: 1 }] },
                    { id: 'q', ref: 'lp', param: 2, points: [{ tick: 0, value: 40 }], state: 'Write' },
                ],
            })],
        }), KINDS);
        const song = docFromLines(made.song);
        const lost = made.report.lost.filter((l) => l.where === 'song: track "a"').map((l) => l.what);
        expect(lost).toEqual(expect.arrayContaining([
            expect.stringMatching(/^the automation lane type: filter \(audio\.filter\) has no input that is the old type in the same units/),
            expect.stringMatching(/^the automation lane gain: filter \(audio\.filter\) has no input that is the old gain_db in the same units/),
            expect.stringMatching(/^the automation lane gone: it moved "nothing", which the song graph does not have/),
            expect.stringMatching(/^1 point of the lane of filter\.resonance lay outside 0\.1 to 20; it is at the nearest/),
        ]));
        // The one that maps keeps its points (at the nearest) and its state: Write is Off.
        expect(song.nodes.get('q')?.sets).toEqual(new Map([['track', '"a"'], ['target', '"filter.resonance"'], ['state', '"Off"'], ['points', '"0:20"']]));
        expect([...song.nodes.values()].filter((n) => n.kind === 'automation')).toHaveLength(1);
    });

    it('two tracks that meet in one effect each get a strip before it, as the mixer makes one before a bus', async () => {
        const made = await importOldProject(withSong({
            sources: { 'src:midi:a': riff('a'), 'src:midi:b': riff('b') },
            graph: {
                nodes: [{ ref: 'a-voice', type: 'keys' }, { ref: 'b-voice', type: 'strings' }, { ref: 'verb', type: 'effect', data: { effectType: 'reverb' } }, { ref: 'out', type: 'speaker', data: { volume: 0.5 } }],
                connections: [{ from: 'a-voice', to: 'verb' }, { from: 'b-voice', to: 'verb' }, { from: 'verb', to: 'out' }],
            },
            tracks: [voiced('a', { gainDb: -6, pan: -0.5, mute: true, automation: [{ id: 'a-fade', ref: 'a-voice:output:gain', param: 0, points: [{ tick: 0, value: -12 }, { tick: 3840, value: 0 }] }] }), voiced('b', { solo: true })],
        }), KINDS);
        const patch = docFromLines(made.patch);
        const song = docFromLines(made.song);
        // The reverb is a bus: one output, at the old speaker's volume, driven by no track.
        expect(patch.wires.get('out.audio')).toBe('reverb.audio');
        expect(patch.wires.has('out.volume')).toBe(false);
        expect(patch.nodes.get('out')?.sets.get('volume')).toBe('0.5');
        // Each track's own sound: an audio.pan, then an audio.gain that glides, before the two meet.
        const a = patch.wires.get('mix.a')!.split('.')[0]!;
        const b = patch.wires.get('mix.b')!.split('.')[0]!;
        for (const [gain, track] of [[a, 'a'], [b, 'b']] as const) {
            expect(patch.nodes.get(gain)).toEqual({ kind: 'audio.gain', sets: new Map([['glide', '0.01']]) });
            expect(patch.wires.get(`${gain}.gain`)).toBe(`${track}.level`);
            const pan = patch.wires.get(`${gain}.audio`)!.split('.')[0]!;
            expect(patch.nodes.get(pan)?.kind).toBe('audio.pan');
            expect(patch.wires.get(`${pan}.pan`)).toBe(`${track}.pan`);
            // From the instrument the track's notes play.
            const voice = [...patch.wires].find(([, source]) => source === `${track}.notes`)![0].split('.')[0];
            expect(patch.wires.get(`${pan}.audio`)).toBe(`${voice}.audio`);
        }
        // The mix is in the song, where the track node reads it: gain, pan, mute and solo.
        expect(Number(song.nodes.get('a')?.sets.get('gain'))).toBeCloseTo(0.501, 3);
        expect(song.nodes.get('a')?.sets.get('pan')).toBe('-0.5');
        expect(song.nodes.get('a')?.sets.get('mute')).toBe('1');
        expect(song.nodes.get('b')?.sets.get('solo')).toBe('1');
        // A lane of the track's gain moves the track node, whose level drives the strip before the bus.
        expect(song.nodes.get('a-fade')?.sets.get('target')).toBe('"gain"');
        expect(laneTrouble(patch, KINDS, 'gain')).toBeNull();
        // The mixer sees both strips as made: a fader moved later adds none.
        for (const track of ['a', 'b']) {
            expect(stripLines(patch, track, new Set(), KINDS).lines).toEqual([]);
            expect(trackStrip(patch, track).stage).not.toBeNull();
        }
        expect(made.report.lost.filter((l) => /not applied/.test(l.what))).toEqual([]);
    });

    it('the speaker\'s volume goes into each track\'s gain, its mute into the track\'s', async () => {
        const made = await importOldProject(withSong({
            sources: { 'src:midi:a': riff('a') },
            graph: { nodes: [{ ref: 'a-voice', type: 'keys' }, { ref: 'out', type: 'speaker', data: { volume: 0.5, isMuted: true } }], connections: [{ from: 'a-voice', to: 'out' }] },
            tracks: [voiced('a', { gainDb: 6 })],
        }), KINDS);
        const song = docFromLines(made.song);
        // +6 dB is 1.995 times; at half volume, 0.9976.
        expect(Number(song.nodes.get('a')?.sets.get('gain'))).toBeCloseTo(0.9976, 3);
        expect(song.nodes.get('a')?.sets.get('mute')).toBe('1');
        expect(made.report.lost.map((l) => l.what)).toEqual(expect.arrayContaining([
            expect.stringMatching(/^the song's speaker out was at 0\.5; each track has an output of its own/),
            expect.stringMatching(/^the song's speaker out was muted, so the track was not heard; it is muted here/),
        ]));
    });

    it('the speaker\'s volume stays apart from a track whose gain a lane moves', async () => {
        const made = await importOldProject(withSong({
            sources: { 'src:midi:a': riff('a') },
            graph: { nodes: [{ ref: 'a-voice', type: 'keys' }, { ref: 'out', type: 'speaker', data: { volume: 0.5 } }], connections: [{ from: 'a-voice', to: 'out' }] },
            tracks: [voiced('a', { gainDb: -6, automation: [{ id: 'a-fade', ref: 'a-voice:output:gain', param: 0, points: [{ tick: 0, value: 0 }] }] })],
        }), KINDS);
        const patch = docFromLines(made.patch);
        const song = docFromLines(made.song);
        // A playing lane replaces the track's gain on the core, so the speaker's half is not in it...
        expect(Number(song.nodes.get('a')?.sets.get('gain'))).toBeCloseTo(0.501, 3);
        // ...but on a stage of its own, before the strip.
        expect(patch.nodes.get('a-speaker')).toEqual({ kind: 'audio.gain', sets: new Map([['gain', '0.5']]) });
        const voice = [...patch.wires].find(([, source]) => source === 'a.notes')![0].split('.')[0];
        expect(patch.wires.get('a-speaker.audio')).toBe(`${voice}.audio`);
        expect(patch.wires.get('a-pan.audio')).toBe('a-speaker.audio');
        expect(patch.wires.get('a-out.audio')).toBe('a-pan.audio');
        expect(patch.wires.get('a-out.volume')).toBe('a.gain');
        // The mixer takes it as the track's strip: a fader or the lane adds none.
        expect(stripLines(patch, 'a', new Set(), KINDS).lines).toEqual([]);
        expect(made.report.lost.filter((l) => /gain takes that in/.test(l.what))).toEqual([]);
    });

    it('a microphone no track records through is left out, not opened to the speaker', async () => {
        const made = await importOldProject(withSong({
            sources: { 'src:midi:a': riff('a') },
            graph: { nodes: [{ ref: 'a-voice', type: 'keys' }, { ref: 'mic', type: 'microphone', data: { isMuted: true } }, { ref: 'out', type: 'speaker' }], connections: [{ from: 'a-voice', to: 'out' }, { from: 'mic', to: 'out' }] },
            tracks: [voiced('a')],
        }), KINDS);
        const patch = docFromLines(made.patch);
        expect([...patch.nodes.values()].filter((n) => n.kind === 'audio.in')).toEqual([]);
        expect(made.report.lost).toEqual(expect.arrayContaining([{ where: 'song: mic', what: 'a microphone no track records through: left out, so no input is opened' }]));
        // The track it sat beside still comes, with its strip.
        expect(patch.wires.get('a-out.volume')).toBe('a.gain');
    });

    it('a track heard straight and through an effect it shares has its strip before its ways part, whatever their order', async () => {
        const direct = { from: 'a-voice', to: 'out' };
        const shared = [{ from: 'a-voice', to: 'verb' }, { from: 'b-voice', to: 'verb' }, { from: 'verb', to: 'out' }];
        for (const connections of [[direct, ...shared], [...shared, direct]]) {
            const made = await importOldProject(withSong({
                sources: { 'src:midi:a': riff('a'), 'src:midi:b': riff('b') },
                graph: { nodes: [{ ref: 'a-voice', type: 'keys' }, { ref: 'b-voice', type: 'strings' }, { ref: 'verb', type: 'effect', data: { effectType: 'reverb' } }, { ref: 'out', type: 'speaker' }], connections },
                tracks: [voiced('a'), voiced('b')],
            }), KINDS);
            const patch = docFromLines(made.patch);
            const voice = [...patch.wires].find(([, source]) => source === 'a.notes')![0].split('.')[0];
            // Everything a's instrument fed now comes from a's strip: its own output and the way into the reverb.
            const fed = [...patch.wires].filter(([, source]) => source === `${voice}.audio`).map(([target]) => target);
            expect(fed).toHaveLength(1);
            const pan = fed[0]!.split('.')[0]!;
            expect(patch.wires.get(`${pan}.pan`)).toBe('a.pan');
            const gain = [...patch.wires].find(([, source]) => source === `${pan}.audio`)![0].split('.')[0]!;
            expect(patch.wires.get(`${gain}.gain`)).toBe('a.level');
            const after = [...patch.wires].filter(([, source]) => source === `${gain}.audio`).map(([target]) => target.split('.')[0]);
            expect(after.map((id) => patch.nodes.get(id!)?.kind).sort()).toEqual(['audio.mix', 'audio.out']);
            // No output takes a's gain as the strip of only one of its ways.
            expect([...patch.wires.values()].filter((source) => source === 'a.gain')).toEqual([]);
            for (const track of ['a', 'b']) expect(stripLines(patch, track, new Set(), KINDS).lines).toEqual([]);
            expect(made.report.lost.filter((l) => /not applied|without the track/.test(l.what))).toEqual([]);
        }
    });

    it('two tracks on one instrument each play their notes, on an instrument of their own', async () => {
        const made = await importOldProject(withSong({
            sources: { 'src:midi:a': riff('a'), 'src:midi:b': riff('b') },
            graph: { nodes: [{ ref: 'voice', type: 'keys' }, { ref: 'out', type: 'speaker' }], connections: [{ from: 'voice', to: 'out' }] },
            tracks: [voiced('a', { ref: 'voice' }), voiced('b', { ref: 'voice' })],
        }), KINDS);
        const patch = docFromLines(made.patch);
        const song = docFromLines(made.song);
        const played = (track: string) => [...patch.wires].find(([, source]) => source === `${track}.notes`)?.[0].split('.')[0];
        const [a, b] = [played('a'), played('b')];
        expect(a).toBeDefined();
        expect(b).toBeDefined();
        expect(a).not.toBe(b);
        // The second is the first again: its kind and settings.
        expect(patch.nodes.get(b!)).toEqual(patch.nodes.get(a!));
        // Each its own strip, its own output.
        for (const [voice, track] of [[a!, 'a'], [b!, 'b']]) {
            const pan = [...patch.wires].find(([, source]) => source === `${voice}.audio`)![0].split('.')[0]!;
            expect(patch.wires.get(`${pan}.pan`)).toBe(`${track}.pan`);
            expect(patch.wires.get(`${[...patch.wires].find(([, source]) => source === `${pan}.audio`)![0].split('.')[0]}.volume`)).toBe(`${track}.gain`);
        }
        expect(made.report.lost.filter((l) => /already takes|not applied/.test(l.what))).toEqual([]);
        // Both tracks' notes are in the song.
        expect([...song.nodes.values()].filter((n) => n.kind === 'note')).toHaveLength(4);
    });

    it('a canvas node whose id reads like a song node keeps its wires; the song\'s node comes under another', async () => {
        const fixtureFile = JSON.parse(fixture('two-takes.workflow.json')) as { nodes: Array<{ id: string; type: string }>; connections: Array<{ sourceNodeId: string; targetNodeId: string }> };
        // The canvas's piano renamed to what the song's own electric piano (ref "keys-voice") would be called.
        const renamed = JSON.parse(JSON.stringify(fixtureFile).replaceAll('"piano"', '"song:keys-voice"')) as typeof fixtureFile;
        expect(renamed.nodes.some((n) => n.id === 'song:keys-voice')).toBe(true);
        expect(renamed.connections.some((c) => c.sourceNodeId === 'song:keys-voice')).toBe(true);
        const plain = await importOldProject(fixtureFile, KINDS, { sound });
        const made = await importOldProject(renamed, KINDS, { sound });
        // The same patch either way: the canvas's piano still plays into its speaker, the song's into its track's strip.
        expect([...docFromLines(made.patch).wires].sort()).toEqual([...docFromLines(plain.patch).wires].sort());
        expect(made.report.song?.tracks).toEqual(plain.report.song?.tracks);
    });

    it('notes, clips and tracks the song file cannot hold as they were', async () => {
        const made = await importOldProject(withSong({
            futureField: 1,
            sources: {
                'src:midi:a': { id: 'src:midi:a', kind: 'midi', name: 'Odd', lengthTick: 3840, notes: [{ id: 'hi', tick: 0, durTick: 480, pitch: 140, vel: 200 }, { id: 'far', tick: 2 ** 25, durTick: 480, pitch: 60 }] },
            },
            graph: { nodes: [{ ref: 'out', type: 'speaker' }], connections: [] },
            tracks: [{
                id: 'a', name: 'Odd', ref: 'nowhere', color: 'tomato', gainDb: 20, pan: 3,
                clips: [{ id: 'c', sourceId: 'src:midi:a', startTick: 0, lengthTick: 960, gain: 9, locked: true, envelope: [{ tick: 0, gain: 1 }], fadeIn: { lengthTick: 5000 } }],
            }],
            codeNodes: [{ id: 'fx', faustSource: 'process = _;', onTrack: 'a' }],
        }), KINDS);
        const song = docFromLines(made.song);
        const lost = made.report.lost.map((l) => `${l.where}: ${l.what}`);
        expect(lost).toEqual(expect.arrayContaining([
            'the song: the field "futureField": the importer does not know it, so it is not carried',
            expect.stringMatching(/^song: notes "Odd": 1 note past the 17,000th beat/),
            expect.stringMatching(/^song: notes "Odd": 1 note had a key outside 0 to 127; it is at the nearest key$/),
            expect.stringMatching(/^song: notes "Odd": 1 note had a velocity outside 0 to 127/),
            expect.stringMatching(/^song: track "Odd": it played no instrument in the old song/),
            expect.stringMatching(/^song: track "Odd": the gain was 20 dB; a track's gain on the core is at most \+12 dB/),
            expect.stringMatching(/^song: track "Odd": the pan was 3; a pan is -1 to 1, so it is 1$/),
            expect.stringMatching(/^song: track "Odd": the colour tomato/),
            expect.stringMatching(/^song: track "Odd": the gain of a clip was 9; a clip's gain is 0 to 4, so it is 4$/),
            expect.stringMatching(/^song: track "Odd": the fade in of a clip was 5000 ticks; a fade lasts at most its clip, 960 whole ticks/),
            expect.stringMatching(/^song: track "Odd": the gain envelope drawn inside a clip: not on the core yet/),
            expect.stringMatching(/^song: track "Odd": a clip was locked/),
            'song: code node fx: a node of Faust code on a track: Faust is not on the core',
        ]));
        expect(song.nodes.get('hi')?.sets.get('key')).toBe('127');
        expect(song.nodes.has('far')).toBe(false);
        expect(song.nodes.get('c')?.sets.get('gain')).toBe('4');
        expect(song.nodes.get('c')?.sets.get('fade_in')).toBe('960');
        // A track with no instrument still comes, as its own node, silent until wired.
        expect(docFromLines(made.patch).nodes.get('odd')?.kind).toBe('timeline.track');
    });

    it('a song saved in a newer format is not carried, and says so', async () => {
        const made = await importOldProject(withSong({ schemaVersion: 9 }), KINDS);
        expect(made.song).toEqual([]);
        expect(made.report.lost).toEqual([{ where: 'the song', what: expect.stringMatching(/newer format \(version 9\)/) }]);
    });

    it('a version 1 song is brought to version 2 first, as the old app did', async () => {
        const made = await importOldProject(withSong({
            schemaVersion: 1,
            sections: [{ id: 's', name: 'Chorus', startBar: 2 }],
            graph: { nodes: [{ ref: 'v', type: 'keys' }], connections: [] },
            tracks: [{ id: 'old', name: 'Old', ref: 'v', clips: [{ id: 'c1', startTick: 0, notes: [{ tick: 0, durTick: 240, pitch: 62 }] }] }],
        } as never), KINDS);
        const song = docFromLines(made.song);
        expect([...song.nodes.values()].filter((n) => n.kind === 'note').map((n) => n.sets.get('key'))).toEqual(['62']);
        expect([...song.nodes.values()].find((n) => n.kind === 'location')?.sets.get('type')).toBe('"section"');
        expect(made.report.lost.filter((l) => /sections/.test(l.what))).toEqual([]);
    });
});
