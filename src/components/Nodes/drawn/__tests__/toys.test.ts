/** Every kind has a picture, and it is one drawing, at rest and alive. */

import { describe, expect, it } from 'vitest';
import type { Kind, KindPort } from '../../../../core/protocol';
import { toyOf } from '../toys';

const port = (name: string, more: Partial<KindPort> = {}): KindPort => ({ name, flow: 'value', type: 'number', ...more });
const kind = (id: string, inputs: KindPort[] = [], out: KindPort[] = []) => ({ id, dir: null, in: inputs, out }) as Kind;
const numbers = (values: Record<string, number>) => Object.entries(values).map(([name, value]) => port(name, { default: value }));

const KINDS = [
    ...['keys.in', 'audio.drums', 'audio.sampler', 'audio.in', 'audio.looper', 'audio.organ', 'instrument.organ', 'audio.out'].map((id) => kind(id)),
    kind('audio.poly', numbers({ attack: 0.01, release: 0.2, level: 0.8 })),
    kind('audio.voice', numbers({ attack: 0.01, decay: 0.1, sustain: 0.7, release: 0.2, level: 0.8, family: 0 })),
    kind('audio.filter', numbers({ cutoff: 1000, resonance: 0.7, mode: 0 })),
    kind('audio.distortion', numbers({ drive: 0.4, level: 1 })),
    kind('audio.delay', numbers({ time: 0.3, feedback: 0.4, mix: 0.5 })),
    kind('audio.reverb', numbers({ size: 0.5, damping: 0.5, mix: 0.4 })),
];

describe('the picture of a kind', () => {
    it.each(KINDS.map((one) => [one.id, one] as const))('of %s is drawn at rest and moves while it is alive', (_, one) => {
        const toy = toyOf(one);
        const rest = toy.shapes(0, 0);
        const drawings = new Set<string>();
        for (const time of [0.05, 0.3, 0.52, 0.9, 1.4]) {
            const now = toy.shapes(time, 1);
            expect(now.map(({ make }) => make)).toEqual(rest.map(({ make }) => make));
            for (const { d, lit = 0 } of now) {
                expect(d).not.toMatch(/NaN|Infinity|undefined/);
                expect(lit).toBeGreaterThanOrEqual(0);
                expect(lit).toBeLessThanOrEqual(1);
            }
            drawings.add(JSON.stringify(now));
        }
        expect(drawings.size).toBeGreaterThan(3);
    });

    it('of any other is a card with its sockets, by what goes through them', () => {
        const plugin = toyOf(kind('clap.some.synth', [port('notes', { flow: 'event', type: 'notes' }), port('audio', { flow: 'stream', type: 'audio' })], [port('audio', { flow: 'stream', type: 'audio' })]));
        expect(plugin.shapes(0, 0).map(({ make }) => make)).toEqual(['card', 'control', 'audio', 'audio']);
        expect(toyOf(undefined).shapes(0, 0).map(({ make }) => make)).toEqual(['card']);
    });
});
