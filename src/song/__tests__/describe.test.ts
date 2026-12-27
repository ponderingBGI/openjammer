import { describe, expect, it } from 'vitest';
import { DESCRIBE_NOTE_CAP, describeArrangement } from '../describe';
import { normalizeArrangement } from '../normalize';
import { buildPaperSketch } from '../songs/paperSketch';
import type { Arrangement } from '../types';

describe('describeArrangement', () => {
    it('summarizes Paper Sketch with names, ids, sections, and bar.beat positions', () => {
        const arr = normalizeArrangement(buildPaperSketch());
        const out = describeArrangement(arr);
        // Title + tempo/meter.
        expect(out).toContain('"Paper Sketch No. 1" — 84 BPM, 4/4');
        // Sections labelled at bar.beat (never raw ticks).
        expect(out).toContain('Sections:');
        expect(out).toContain('Intro (1.1)');
        expect(out).toContain('Lift (9.1)');
        // Each track named + its stable id (what the verbs target).
        for (const t of arr.tracks) {
            expect(out).toContain(`id ${t.id}`);
        }
        expect(out).toContain('Nylon Chords');
        // Pitch range rendered as note names, not raw MIDI.
        expect(out).toMatch(/[A-G]#?-?\d–[A-G]#?-?\d/);
        // Clips named by id so the agent can target them.
        expect(out).toContain(`clip ${arr.tracks[0]!.clips[0]!.id}`);
        // The chords track's automation lane is surfaced.
        expect(out).toContain('automation');
    });

    it('handles an empty arrangement gracefully', () => {
        const empty: Arrangement = { name: 'Blank', tempoBpm: 120, graph: { nodes: [] }, tracks: [] };
        const out = describeArrangement(empty);
        expect(out).toContain('"Blank" — 120 BPM');
        expect(out).toContain('No tracks yet');
    });

    it('marks a muted track', () => {
        const arr = normalizeArrangement({
            name: 'm',
            tempoBpm: 120,
            graph: { nodes: [{ ref: 'k', type: 'keys' }] },
            tracks: [{ ref: 'k', name: 'Keys', mute: true, clips: [] }],
        });
        expect(describeArrangement(arr)).toContain('MUTED');
    });

    it('BC-30..37 lists addressable note details per clip', () => {
        const arr = normalizeArrangement({
            name: 'Notes',
            tempoBpm: 120,
            graph: { nodes: [{ ref: 'keys', type: 'keys' }] },
            sources: {
                melody: {
                    id: 'melody', kind: 'midi', name: 'Melody', lengthTick: 960,
                    notes: [
                        { id: 'outside', tick: 0, durTick: 60, pitch: 48, vel: 12 },
                        { id: 'target', tick: 240, durTick: 120, pitch: 64, vel: 91 },
                    ],
                },
            },
            tracks: [{ ref: 'keys', clips: [{ id: 'clip-a', sourceId: 'melody', startTick: 0, sourceStart: 120, lengthTick: 480 }] }],
        });

        const out = describeArrangement(arr);
        expect(out).toContain('notes (first 1 of 1)');
        expect(out).toContain('{id target, pitch 64, tick 240, durTick 120, vel 91}');
        expect(out).not.toContain('{id outside,');
    });

    it('caps dense per-clip note details and reports the omitted count', () => {
        const count = DESCRIBE_NOTE_CAP + 3;
        const arr = normalizeArrangement({
            name: 'Dense', tempoBpm: 120, graph: { nodes: [{ ref: 'keys', type: 'keys' }] },
            sources: {
                dense: {
                    id: 'dense', kind: 'midi', name: 'Dense', lengthTick: count * 10,
                    notes: Array.from({ length: count }, (_, index) => ({
                        id: `n${index}`, tick: index * 10, durTick: 8, pitch: 60, vel: index,
                    })),
                },
            },
            tracks: [{ ref: 'keys', clips: [{ id: 'dense-clip', sourceId: 'dense', startTick: 0, lengthTick: count * 10 }] }],
        });

        const out = describeArrangement(arr);
        expect(out).toContain(`notes (first ${DESCRIBE_NOTE_CAP} of ${count})`);
        expect(out).toContain(`{id n${DESCRIBE_NOTE_CAP - 1},`);
        expect(out).not.toContain(`{id n${DESCRIBE_NOTE_CAP},`);
        expect(out).toContain('+3 more');
    });

    it('supports compact summary, pagination, and track/bar filtering on large arrangements', () => {
        const ppq = 960;
        const bar = ppq * 4;
        const sources: Record<string, { id: string; kind: 'midi'; name: string; lengthTick: number; notes: Array<{ id: string; tick: number; durTick: number; pitch: number; vel: number }> }> = {};
        const tracks = Array.from({ length: 60 }, (_, t) => {
            const sid = `s-${t}`;
            sources[sid] = {
                id: sid,
                kind: 'midi',
                name: `Src ${t}`,
                lengthTick: bar * 8,
                notes: [
                    { id: `n-${t}-0`, tick: 0, durTick: ppq, pitch: 60 + (t % 12), vel: 90 },
                    { id: `n-${t}-1`, tick: bar * 4, durTick: ppq, pitch: 64 + (t % 12), vel: 95 },
                ],
            };
            return {
                id: `track-${t}`,
                ref: `inst_${t}`,
                name: t === 0 ? 'Lead' : t === 59 ? 'Bass' : `Inst ${t}`,
                clips: [
                    { id: `c-${t}-a`, sourceId: sid, startTick: 0, lengthTick: bar * 4 },
                    { id: `c-${t}-b`, sourceId: sid, startTick: bar * 4, sourceStart: bar * 4, lengthTick: bar * 4 },
                ],
            };
        });
        const arr = normalizeArrangement({
            name: 'Big Song',
            tempoBpm: 120,
            ppq,
            graph: { nodes: [] },
            sources,
            tracks,
        });

        const sum1 = describeArrangement(arr, { summary: true, page: 1 });
        expect(sum1).toContain('Tracks (1–40 of 60, page 1/2, summary):');
        expect(sum1).toContain('1. "Lead"');
        expect(sum1).not.toContain('41. "Inst 40"');
        expect(sum1).not.toContain('• clip ');
        expect(sum1).toContain('next page: read_song with page=2, summary=true');

        const sum2 = describeArrangement(arr, { summary: true, page: 2 });
        expect(sum2).toContain('Tracks (41–60 of 60, page 2/2, summary):');
        expect(sum2).toContain('60. "Bass"');

        const filtered = describeArrangement(arr, { tracks: ['lead', 'track-59'], fromBar: 5, toBar: 8 });
        expect(filtered).toContain('1. "Lead"');
        expect(filtered).toContain('60. "Bass"');
        expect(filtered).not.toContain('2. "Inst 1"');
        expect(filtered).toContain('clip c-0-b');
        expect(filtered).not.toContain('clip c-0-a');
        expect(filtered).toContain('{id n-0-1,');
    });
});
