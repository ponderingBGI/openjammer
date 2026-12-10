/**
 * The mixer on the core, without an engine: a track's gain in dB as the
 * song's linear gain, the strip a track's sound goes through (made for a
 * track that lacks one, kept where it is there), which tracks a change of
 * the mix touches, and which output each track's meter reads.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { Arrangement } from '../../song/types';
import { dbFromGain, gainFromDb, meterOutputs, mixChanged, onlyLevelsMoved, soundOut, stripLines, stripOutputs, trackStrip } from '../coreMixer';
import { applyOp, cloneDoc, docFromLines, parseOp, type CoreDoc } from '../protocol';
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
        expect(trackStrip(OLD, 'lead')).toEqual({ out: null, pan: null });
        expect(soundOut(OLD, 'lead')).toBe('lead-out');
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
        expect(trackStrip(made, 'lead')).toEqual({ out: 'lead-out', pan: 'lead-pan' });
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
        expect(onlyLevelsMoved(ARR, { ...ARR, tracks: [{ ...ARR.tracks[0]!, gainDb: -3, clips: [] }, ARR.tracks[1]!] })).toBe(false);
        expect(onlyLevelsMoved(ARR, ARR)).toBe(false);
        expect(onlyLevelsMoved(null, ARR)).toBe(false);
    });

    it('meters each track from its strips\' outputs, by its ref and its id', () => {
        const made = trackPatchLines(ARR, docFromLines([]), new Set());
        let patch = apply(docFromLines([]), made.lines);
        expect(stripOutputs(patch, 'lead')).toEqual(['lead-out']);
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
});
