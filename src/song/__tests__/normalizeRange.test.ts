import { describe, expect, it } from 'vitest';
import { normalizeArrangement } from '../normalize';
import type { Arrangement } from '../types';

describe('normalizeArrangement canonical note range collision safety', () => {
    it('deduplicates collisions between canonical note ranges and later tracks/clips/notes', () => {
        const raw: Arrangement = {
            name: 'collide',
            tempoBpm: 120,
            ppq: 960,
            graph: { nodes: [], connections: [] },
            sources: {
                s0: {
                    id: 's0',
                    kind: 'midi',
                    name: 's0',
                    lengthTick: 960,
                    notes: [
                        { id: 's0.n0', tick: 0, durTick: 240, pitch: 60, vel: 90 },
                        { id: 's0.n1', tick: 240, durTick: 240, pitch: 62, vel: 90 },
                    ],
                },
                s1: {
                    id: 's1',
                    kind: 'midi',
                    name: 's1',
                    lengthTick: 960,
                    notes: [
                        // Collides with s0's reserved note range and pre-empts s2.n0
                        { id: 's0.n1', tick: 0, durTick: 240, pitch: 64, vel: 90 },
                        { id: 's2.n0', tick: 240, durTick: 240, pitch: 65, vel: 90 },
                    ],
                },
                s2: {
                    id: 's2',
                    kind: 'midi',
                    name: 's2',
                    lengthTick: 960,
                    notes: [
                        { id: 's2.n0', tick: 0, durTick: 240, pitch: 67, vel: 90 },
                        { tick: 240, durTick: 240, pitch: 69, vel: 90 },
                    ],
                },
            },
            tracks: [
                // Track id collides with s0.n0
                { id: 's0.n0', ref: 't0', clips: [{ id: 's0.n1', sourceId: 's0', startTick: 0, lengthTick: 960 }] },
            ],
        };

        const out = normalizeArrangement(raw);
        const s0 = out.sources!.s0!;
        const s1 = out.sources!.s1!;
        const s2 = out.sources!.s2!;
        expect(s0.kind === 'midi' && s0.notes.map((n) => n.id)).toEqual(['s0.n0', 's0.n1']);
        expect(s1.kind === 'midi' && s1.notes.map((n) => n.id)).toEqual(['s0.n1#2', 's2.n0']);
        expect(s2.kind === 'midi' && s2.notes.map((n) => n.id)).toEqual(['s2.n0#2', 's2.n1']);
        expect(out.tracks[0]!.id).toBe('s0.n0#2');
        expect(out.tracks[0]!.clips[0]!.id).toBe('s0.n1#3');

        // Idempotent second pass produces identical output.
        expect(normalizeArrangement(out)).toEqual(out);
    });
});
