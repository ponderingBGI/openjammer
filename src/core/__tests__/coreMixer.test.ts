/**
 * The mixer on the core, without an engine: a track's gain in dB as the
 * song's linear gain, the strip a track's sound goes through (made for a
 * track that lacks one, kept where it is there), which tracks a change of
 * the mix touches, and which output each track's meter reads.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { Arrangement, ArrangementClip } from '../../song/types';
import { meterOutputs, mixChanged, onlyLevelsMoved, sharedOut, stripLines } from '../coreMixer';
import { dbFromGain, gainFromDb } from '../../song/automation';
import { applyOp, cloneDoc, docFromLines, parseOp, splitRef, type CoreDoc, type Kind, type KindPort } from '../protocol';
import { trackPatchLines } from '../coreSong';
import { setSongNames } from '../coreSongNotes';

function apply(doc: CoreDoc, lines: readonly string[]): CoreDoc {
    const made = cloneDoc(doc);
    for (const line of lines) applyOp(made, parseOp(line)!);
    return made;
}

/** A track made before the mixer was on the core: its voice straight into an output, set to half. */
const OLD = docFromLines([
    'node clock ctl.transport autoplay=0',
    'node lead timeline.track',
    'node lead-voice audio.poly',
    'node lead-out audio.out volume=0.5',
    'wire clock.beat -> lead.clock',
    'wire lead.notes -> lead-voice.notes',
    'wire lead-voice.audio -> lead-out.audio',
]);

const ARR: Arrangement = {
    name: 'Mix', tempoBpm: 120, ppq: 960, timeSignature: [4, 4],
    graph: { nodes: [], connections: [] },
    tracks: [
        { id: 'lead', ref: 'lead-voice', name: 'Lead', clips: [] },
        { id: 'drums', ref: 'drums', name: 'Drums', clips: [] },
    ],
};

afterEach(() => setSongNames(new Map()));

describe('the mixer on the core', () => {
    it('keeps a track\'s gain linear in the song and shows it in dB', () => {
        expect(gainFromDb(0)).toBe(1);
        expect(gainFromDb(-6)).toBeCloseTo(0.501187, 6);
        expect(gainFromDb(6)).toBeCloseTo(1.995262, 6);
        expect(gainFromDb(12)).toBeCloseTo(3.981072, 6);
        // The fader's bottom and below is silence; past its top is its top.
        expect(gainFromDb(-60)).toBe(0);
        expect(gainFromDb(-90)).toBe(0);
        expect(gainFromDb(40)).toBeCloseTo(3.981072, 6);
        expect(dbFromGain(0)).toBe(-60);
        expect(dbFromGain(1)).toBe(0);
        expect(dbFromGain(0.5011872)).toBe(-6);
        expect(dbFromGain(4)).toBe(12);
        for (const db of [-59.5, -24, -3.5, 0.5, 11.5]) expect(dbFromGain(gainFromDb(db))).toBe(db);
    });

    it('gives a track made before the mixer its strip, keeping its sound path and carrying its output\'s volume', () => {
        const edit = stripLines(OLD, 'lead');
        expect(edit).toEqual({
            lines: [
                'unset lead-out.volume',
                'wire lead.gain -> lead-out.volume',
                'wire lead.muted -> lead-out.mute',
                'node lead-pan audio.pan',
                'unwire lead-out.audio',
                'wire lead-voice.audio -> lead-pan.audio',
                'wire lead-pan.audio -> lead-out.audio',
                'wire lead.pan -> lead-pan.pan',
            ],
            carried: 0.5,
        });
        const made = apply(OLD, edit.lines);
        expect(made.wires.get('lead-out.volume')).toBe('lead.gain');
        expect(made.wires.get('lead-pan.pan')).toBe('lead.pan');
        // Made once: asked again, nothing.
        expect(stripLines(made, 'lead')).toEqual({ lines: [] });
    });

    it('follows the sound through effects to its output, and uses a pan already before it', () => {
        const chain = docFromLines([
            'node lead timeline.track',
            'node v audio.poly',
            'node verb audio.reverb',
            'node p audio.pan pan=0.3',
            'node o audio.out',
            'wire lead.notes -> v.notes',
            'wire v.audio -> verb.audio',
            'wire verb.audio -> p.audio',
            'wire p.audio -> o.audio',
        ]);
        expect(stripLines(chain, 'lead')).toEqual({ lines: ['wire lead.gain -> o.volume', 'wire lead.muted -> o.mute', 'wire lead.pan -> p.pan'] });
        // An input already wired from something else is left as it is.
        const held = apply(chain, ['node lfo ctl.lfo', 'wire lfo.value -> o.volume']);
        expect(stripLines(held, 'lead').lines).not.toContain('wire lead.gain -> o.volume');
        // A track whose sound reaches no output gets nothing, and a node that is not a track neither.
        expect(stripLines(docFromLines(['node lead timeline.track', 'node v audio.poly', 'wire lead.notes -> v.notes']), 'lead')).toEqual({ lines: [] });
        expect(stripLines(chain, 'v')).toEqual({ lines: [] });
    });

    it('takes a track\'s own recorded sound to its output', () => {
        const audio = docFromLines(['node drums timeline.track', 'node drums-sound audio.out', 'wire drums.audio -> drums-sound.audio']);
        const lines = stripLines(audio, 'drums').lines;
        expect(lines).toContain('wire drums.audio -> drums-pan.audio');
        expect(lines).toContain('wire drums-pan.audio -> drums-sound.audio');
    });

    it('names the tracks a change of the mix needs strips for: those changed, and all on a solo', () => {
        const gain: Arrangement = { ...ARR, tracks: [{ ...ARR.tracks[0]!, gainDb: -3 }, ARR.tracks[1]!] };
        expect(mixChanged(ARR, gain)).toEqual(['lead']);
        const muted: Arrangement = { ...ARR, tracks: [ARR.tracks[0]!, { ...ARR.tracks[1]!, mute: true }] };
        expect(mixChanged(ARR, muted)).toEqual(['drums']);
        const soloed: Arrangement = { ...ARR, tracks: [{ ...ARR.tracks[0]!, solo: true }, ARR.tracks[1]!] };
        expect(mixChanged(ARR, soloed)).toEqual(['lead', 'drums']);
        const renamed: Arrangement = { ...ARR, tracks: [{ ...ARR.tracks[0]!, name: 'Lead 2' }, ARR.tracks[1]!] };
        expect(mixChanged(ARR, renamed)).toEqual([]);
        // A track just added has nothing to compare: its strip comes with it.
        expect(mixChanged(null, gain)).toEqual([]);
    });

    it('knows a fader or a pan moving from any other change', () => {
        const gain: Arrangement = { ...ARR, tracks: [{ ...ARR.tracks[0]!, gainDb: -3 }, ARR.tracks[1]!] };
        expect(onlyLevelsMoved(ARR, gain)).toBe(true);
        expect(onlyLevelsMoved(gain, { ...gain, tracks: [{ ...gain.tracks[0]!, pan: 0.2 }, gain.tracks[1]!] })).toBe(true);
        expect(onlyLevelsMoved(ARR, { ...ARR, tracks: [{ ...ARR.tracks[0]!, mute: true }, ARR.tracks[1]!] })).toBe(false);
        expect(onlyLevelsMoved(ARR, { ...ARR, tempoBpm: 90 })).toBe(false);
        const clip = { id: 'c', sourceId: 'm', startTick: 0, lengthTick: 960 };
        const withClip = (one: ArrangementClip): Arrangement => ({ ...ARR, sources: { m: { id: 'm', kind: 'midi', name: 'M', notes: [], lengthTick: 960 } }, tracks: [{ ...ARR.tracks[0]!, clips: [one] }, ARR.tracks[1]!] });
        const before = withClip(clip);
        expect(onlyLevelsMoved(ARR, before)).toBe(false);
        // The level of a clip is one too; where it lies is not.
        const louder = { ...before, tracks: [{ ...before.tracks[0]!, clips: [{ ...clip, gain: 2 }] }, before.tracks[1]!] };
        expect(onlyLevelsMoved(before, louder)).toBe(true);
        expect(onlyLevelsMoved(before, { ...before, tracks: [{ ...before.tracks[0]!, clips: [{ ...clip, gain: 2, startTick: 960 }] }, before.tracks[1]!] })).toBe(false);
        // A clip of notes is heard at its level through its track's strip.
        expect(mixChanged(before, louder)).toEqual([ARR.tracks[0]!.id ?? ARR.tracks[0]!.ref]);
        // A point of its line in the hand is a level moving too: it is heard before it is let go.
        const lined = (value: number): Arrangement => ({ ...ARR, tracks: [{ ...ARR.tracks[0]!, automation: [{ id: 'l', ref: 'lead:output:gain', param: 0, points: [{ tick: 0, value }] }] }, ARR.tracks[1]!] });
        expect(onlyLevelsMoved(lined(-3), lined(-6))).toBe(true);
        expect(onlyLevelsMoved(ARR, ARR)).toBe(false);
        expect(onlyLevelsMoved(null, ARR)).toBe(false);
    });

    it('gives both of a track\'s paths their strip: its instrument\'s output and its recorded sound\'s', () => {
        // Made before the mixer: the voice into one output, the track's own sound into another, both at half.
        const two = apply(OLD, ['node lead-sound audio.out volume=0.5', 'wire lead.audio -> lead-sound.audio']);
        const edit = stripLines(two, 'lead');
        expect(edit.carried).toBe(0.5);
        const patch = apply(two, edit.lines);
        for (const out of ['lead-out', 'lead-sound']) {
            expect(patch.wires.get(`${out}.volume`)).toBe('lead.gain');
            expect(patch.wires.get(`${out}.mute`)).toBe('lead.muted');
            expect(patch.nodes.get(out)!.sets.has('volume')).toBe(false);
            // Each through a pan of its own that the track drives.
            const pan = splitRef(patch.wires.get(`${out}.audio`)!)[0];
            expect(patch.nodes.get(pan)!.kind).toBe('audio.pan');
            expect(patch.wires.get(`${pan}.pan`)).toBe('lead.pan');
        }
        expect([...patch.wires].filter(([, from]) => from === 'lead.gain').map(([to]) => to).sort()).toEqual(['lead-out.volume', 'lead-sound.volume']);
        // Both done: nothing more to make.
        expect(stripLines(patch, 'lead')).toEqual({ lines: [] });
        // A strip on one path already: only the other is made.
        const half = apply(two, ['unset lead-out.volume', 'wire lead.gain -> lead-out.volume', 'wire lead.muted -> lead-out.mute', 'node p audio.pan', 'unwire lead-out.audio', 'wire lead-voice.audio -> p.audio', 'wire p.audio -> lead-out.audio', 'wire lead.pan -> p.pan']);
        const rest = stripLines(half, 'lead');
        expect(rest.lines).toContain('wire lead.gain -> lead-sound.volume');
        expect(rest.lines.some((line) => line.includes('lead-out'))).toBe(false);
    });

    it('names every track when a soloed track is put back or taken away', () => {
        const a = { id: 'a', ref: 'a', clips: [] };
        const b = { id: 'b', ref: 'b', clips: [] };
        const c = { id: 'c', ref: 'c', clips: [], solo: true };
        const without: Arrangement = { ...ARR, tracks: [a, b] };
        const withSolo: Arrangement = { ...ARR, tracks: [a, b, c] };
        // An undone removal puts the soloed track back: a and b are left out now.
        expect(mixChanged(without, withSolo)).toEqual(['a', 'b', 'c']);
        // Its removal lets them be heard again.
        expect(mixChanged(withSolo, without)).toEqual(['a', 'b']);
        // A track put back unsoloed changes nobody's mix.
        expect(mixChanged(without, { ...ARR, tracks: [a, b, { id: 'd', ref: 'd', clips: [] }] })).toEqual([]);
    });

    it('puts the strip of a track whose output is a bus on its own sound, and leaves the bus as it is', () => {
        // Two tracks' voices into one mix and one output, set to half.
        const BUS = docFromLines([
            'node clock ctl.transport autoplay=0',
            'node lead timeline.track', 'node lead-voice audio.poly',
            'node bass timeline.track', 'node bass-voice audio.poly',
            'node lfo ctl.lfo',
            'node bus audio.mix', 'node out audio.out volume=0.5',
            'wire clock.beat -> lead.clock', 'wire clock.beat -> bass.clock',
            'wire lead.notes -> lead-voice.notes', 'wire bass.notes -> bass-voice.notes',
            'wire lfo.value -> lead-voice.level',
            'wire lead-voice.audio -> bus.a', 'wire bass-voice.audio -> bus.b',
            'wire bus.audio -> out.audio',
        ]);
        const port = (name: string, flow: KindPort['flow']): KindPort => ({ name, flow, type: flow === 'stream' ? 'audio' : 'number' });
        const kind = (id: string, ins: KindPort[], outs: KindPort[]): [string, Kind] => [id, { id, dir: null, in: ins, out: outs }];
        const kinds = new Map([
            kind('audio.poly', [port('notes', 'event'), port('level', 'value')], [port('audio', 'stream')]),
            kind('audio.mix', [port('a', 'stream'), port('b', 'stream')], [port('audio', 'stream')]),
            kind('ctl.lfo', [], [port('value', 'value')]),
        ]);
        expect(sharedOut(BUS, 'lead', 'out', kinds)).toBe(true);
        const edit = stripLines(BUS, 'lead', new Set(), kinds);
        expect(edit).toEqual({ lines: [
            'unwire bus.a',
            'node lead-pan audio.pan', 'node lead-gain audio.gain glide=0.01',
            'wire lead-voice.audio -> lead-pan.audio', 'wire lead-pan.audio -> lead-gain.audio',
            'wire lead.pan -> lead-pan.pan', 'wire lead.level -> lead-gain.gain',
            'wire lead-gain.audio -> bus.a',
        ] });
        let patch = apply(BUS, edit.lines);
        // The bus is the other track's too: its output keeps its own volume, mute and input.
        expect(patch.nodes.get('out')!.sets.get('volume')).toBe('0.5');
        expect(patch.wires.has('out.volume')).toBe(false);
        expect(patch.wires.has('out.mute')).toBe(false);
        expect(patch.wires.get('out.audio')).toBe('bus.audio');
        expect(patch.wires.get('bus.b')).toBe('bass-voice.audio');
        expect(patch.wires.get('lead-pan.pan')).toBe('lead.pan');
        expect(patch.wires.get('lead-gain.gain')).toBe('lead.level');
        expect([...patch.wires.values()]).not.toContain('lead.gain');
        // Made once: asked again, it has its strip.
        expect(stripLines(patch, 'lead', new Set(), kinds)).toEqual({ lines: [] });
        // The other track gets its own, beside it.
        patch = apply(patch, stripLines(patch, 'bass', new Set(), kinds).lines);
        expect(patch.wires.get('bus.b')).toBe('bass-gain.audio');
        expect(patch.wires.get('bass-gain.gain')).toBe('bass.level');
        // Neither meters the bus as its own: each is as loud as the end of its strip.
        const both: Arrangement = { ...ARR, tracks: [{ id: 'lead', ref: 'lead-voice', clips: [] }, { id: 'bass', ref: 'bass-voice', clips: [] }] };
        expect(meterOutputs(patch, both)).toEqual(new Map([['lead-voice', ['lead-gain.audio']], ['lead', ['lead-gain.audio']], ['bass-voice', ['bass-gain.audio']], ['bass', ['bass-gain.audio']]]));
        // A source that is no track's (an oscillator into the mix) makes a bus too; a value wire does not.
        const alone = docFromLines([
            'node lead timeline.track', 'node lead-voice audio.poly', 'node lfo ctl.lfo', 'node osc audio.sine',
            'node bus audio.mix', 'node out audio.out',
            'wire lead.notes -> lead-voice.notes', 'wire lfo.value -> lead-voice.level',
            'wire lead-voice.audio -> bus.a', 'wire bus.audio -> out.audio',
        ]);
        expect(sharedOut(alone, 'lead', 'out', kinds)).toBe(false);
        expect(stripLines(alone, 'lead', new Set(), kinds).lines).toContain('wire lead.gain -> out.volume');
        const joined = apply(alone, ['wire osc.audio -> bus.b']);
        expect(sharedOut(joined, 'lead', 'out', kinds)).toBe(true);
        expect(stripLines(joined, 'lead', new Set(), kinds).lines).toContain('wire lead.level -> lead-gain.gain');
    });

    it('gives no strip to a track that plays an instrument another track plays', () => {
        // Two tracks' notes merged into one voice: its sound is neither's own to set apart.
        const merged = docFromLines([
            'node lead timeline.track', 'node bass timeline.track', 'node both notes.merge',
            'node voice audio.poly', 'node out audio.out',
            'wire lead.notes -> both.a', 'wire bass.notes -> both.b', 'wire both.notes -> voice.notes',
            'wire voice.audio -> out.audio',
        ]);
        expect(sharedOut(merged, 'lead', 'out')).toBe(true);
        expect(stripLines(merged, 'lead')).toEqual({ lines: [] });
        expect(stripLines(merged, 'bass')).toEqual({ lines: [] });
        // With the other track's notes gone, it is the lead's alone again.
        const alone = apply(merged, ['unwire both.b']);
        expect(sharedOut(alone, 'lead', 'out')).toBe(false);
        expect(stripLines(alone, 'lead').lines).toContain('wire lead.gain -> out.volume');
    });

    it('the first track of a patch that is played already goes into that wire, with no voice of its own', () => {
        const start = docFromLines([
            'node keys keys.in', 'node synth audio.poly', 'node out audio.out',
            'wire keys.notes -> synth.notes', 'wire keys.bend -> synth.bend', 'wire synth.audio -> out.audio',
        ]);
        const made = trackPatchLines(ARR, start, new Set());
        const patch = apply(start, made.lines);
        // An input holds one wire: the keys' is taken off before the track's goes on.
        const off = made.lines.indexOf('unwire synth.notes');
        expect(off).toBeGreaterThanOrEqual(0);
        expect(off).toBeLessThan(made.lines.indexOf('wire lead.notes -> synth.notes'));
        expect(patch.wires.get('lead.input')).toBe('keys.notes');
        expect(patch.wires.get('synth.notes')).toBe('lead.notes');
        expect(patch.wires.get('synth.bend')).toBe('keys.bend');
        // Its mix is on the instrument's own sound: the speaker's level stays the hand's.
        expect(patch.nodes.get('lead-pan')?.kind).toBe('audio.pan');
        expect(patch.nodes.get('lead-gain')?.kind).toBe('audio.gain');
        expect(patch.wires.get('lead-pan.audio')).toBe('synth.audio');
        expect(patch.wires.get('lead-gain.audio')).toBe('lead-pan.audio');
        expect(patch.wires.get('out.audio')).toBe('lead-gain.audio');
        expect(patch.wires.get('lead-pan.pan')).toBe('lead.pan');
        expect(patch.wires.get('lead-gain.gain')).toBe('lead.level');
        expect(patch.wires.has('out.volume')).toBe(false);
        expect(patch.wires.has('out.mute')).toBe(false);
        expect(patch.nodes.has('lead-voice')).toBe(false);
        // The second track makes its own.
        expect(patch.wires.get('drums-voice.notes') ?? [...patch.wires].find(([, from]) => from === 'drums.notes')?.[0]).toBeTruthy();
    });

    it('a track takes the instrument its ref names, also when the patch has tracks already', () => {
        const start = docFromLines([
            'node clock ctl.transport autoplay=0',
            'node keys keys.in', 'node pads midi.in', 'node synth audio.poly', 'node drum audio.poly', 'node out audio.out', 'node side audio.out',
            'node lead timeline.track',
            'wire clock.beat -> lead.clock', 'wire keys.notes -> lead.input', 'wire lead.notes -> synth.notes', 'wire synth.audio -> out.audio',
            'wire pads.notes -> drum.notes', 'wire drum.audio -> side.audio',
        ]);
        const arr: Arrangement = { ...ARR, tracks: [{ id: 'lead', ref: 'synth', clips: [] }, { id: 'drums', ref: 'drum', clips: [] }] };
        const made = trackPatchLines(arr, start, new Set());
        expect(made.tracks).toEqual(['drums']);
        const patch = apply(start, made.lines);
        expect(patch.wires.get('drums.input')).toBe('pads.notes');
        expect(patch.wires.get('drum.notes')).toBe('drums.notes');
        expect(patch.wires.get('side.audio')).toBe('drums-gain.audio');
        expect(patch.wires.get('drums-gain.gain')).toBe('drums.level');
        expect(patch.wires.has('side.volume')).toBe(false);
        expect(patch.nodes.has('drums-voice')).toBe(false);
        // The track there before is as it was.
        expect(patch.wires.get('lead.input')).toBe('keys.notes');
        expect(patch.wires.get('synth.notes')).toBe('lead.notes');
        // One whose ref names nothing in the patch takes no one's instrument: it gets a voice.
        const own = apply(start, trackPatchLines({ ...arr, tracks: [arr.tracks[0]!, { id: 'drums', ref: 'drums', clips: [] }] }, start, new Set()).lines);
        expect(own.wires.get('drum.notes')).toBe('pads.notes');
        expect(own.wires.get('drums-voice.notes')).toBe('drums.notes');
    });

    it('two tracks made in one go each take the instrument their ref names, and no two take the same', () => {
        const start = docFromLines([
            'node keys keys.in', 'node pads midi.in', 'node synth audio.poly', 'node drum audio.poly', 'node out audio.out', 'node side audio.out',
            'wire keys.notes -> synth.notes', 'wire synth.audio -> out.audio', 'wire pads.notes -> drum.notes', 'wire drum.audio -> side.audio',
        ]);
        const track = (id: string, ref: string) => ({ id, ref, clips: [] });
        const patch = apply(start, trackPatchLines({ ...ARR, tracks: [track('a', 'synth'), track('b', 'drum'), track('c', 'drum')] }, start, new Set()).lines);
        expect(patch.wires.get('synth.notes')).toBe('a.notes');
        expect(patch.wires.get('drum.notes')).toBe('b.notes');
        expect(patch.wires.get('b.input')).toBe('pads.notes');
        expect(patch.wires.get('c-voice.notes')).toBe('c.notes');
    });

    it('meters each track from its strips\' outputs, by its ref and its id', () => {
        const made = trackPatchLines(ARR, docFromLines([]), new Set());
        let patch = apply(docFromLines([]), made.lines);
        expect(patch.wires.get('lead-out.volume')).toBe('lead.gain');
        expect(meterOutputs(patch, ARR)).toEqual(new Map([
            ['lead-voice', ['lead-out']], ['lead', ['lead-out']],
            ['drums', ['drums-out']],
        ]));
        // A track with a second strip, for its recorded sound, reads the louder of the two.
        patch = apply(patch, ['node drums-sound-pan audio.pan', 'node drums-sound audio.out', 'wire drums.audio -> drums-sound-pan.audio', 'wire drums-sound-pan.audio -> drums-sound.audio', 'wire drums.gain -> drums-sound.volume']);
        expect(meterOutputs(patch, ARR).get('drums')).toEqual(['drums-out', 'drums-sound']);
        // A track with no strip yet reads the output its sound reaches.
        expect(meterOutputs(OLD, { ...ARR, tracks: [ARR.tracks[0]!] })).toEqual(new Map([['lead-voice', ['lead-out']], ['lead', ['lead-out']]]));
    });

    it('meters a hundred tracks, each from its own output, the wires read once for them all', () => {
        const arr: Arrangement = { ...ARR, tracks: Array.from({ length: 100 }, (_, at) => ({ id: `t${at}`, ref: `t${at}`, name: `T${at}`, clips: [] })) };
        const made = trackPatchLines(arr, docFromLines([]), new Set());
        const patch = apply(docFromLines([]), made.lines);
        const outs = meterOutputs(patch, arr);
        expect(outs.size).toBe(100);
        for (const track of arr.tracks) {
            expect(outs.get(track.id!)).toEqual([`${track.id}-out`]);
        }
        // Before the strips: the output each track's sound reaches.
        const bare = apply(patch, arr.tracks.flatMap((track) => [`unwire ${track.id}-out.volume`]));
        const read = meterOutputs(bare, arr);
        for (const track of arr.tracks) expect(read.get(track.id!)).toEqual([`${track.id}-out`]);
    });

    it('follows the sound to the output the patch wires first, as it did reading every wire', () => {
        const two = docFromLines([
            'node lead timeline.track',
            'node voice audio.poly',
            'node first audio.out', 'node second audio.out',
            'wire lead.notes -> voice.notes',
            'wire voice.audio -> second.audio',
            'wire voice.audio -> first.audio',
        ]);
        expect(meterOutputs(two, { ...ARR, tracks: [{ id: 'lead', ref: 'voice', name: 'Lead', clips: [] }] }).get('lead')).toEqual(['second']);
    });
});
