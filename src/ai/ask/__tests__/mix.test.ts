/** What an agent reads of the whole mix at one look. */

import { describe, expect, it } from 'vitest';
import shipped from '../../../core/__tests__/fixtures/kinds.json';
import type { CoreGraphBinding } from '../../../core/coreGraph';
import { docFromLines, type Kind } from '../../../core/protocol';
import { lookAtMix } from '../mix';

const RATE = 48_000;
const kinds = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));

/** An engine whose outputs carry a tone as loud as `levels` says, a tenth of a second at a time. */
function playing(lines: string[], levels: Record<string, number>, insides: Record<string, string[]> = {}, more: Kind[] = []) {
    const layout = docFromLines([]);
    const asked = new Set<string>();
    const session = {
        watched: new Set(),
        values: new Map(),
        insides: new Map(Object.entries(insides).map(([id, inside]) => [id, { patch: docFromLines(inside), layout }])),
        request: async (line: string) => ({ ok: true, reasons: [], lines: [{ head: 'value', rest: `${line.split(' ')[1]} 0.5` }] }),
        tap: async (ref: string, since?: number) => {
            asked.add(ref);
            if (!(ref in levels)) return null;
            const samples = Float32Array.from({ length: since === undefined ? 0 : RATE / 5 }, (_, at) => levels[ref]! * Math.sin((2 * Math.PI * 997 * (since! + Math.floor(at / 2))) / RATE));
            return { frame: since ?? 0, rate: RATE, channels: 2, samples };
        },
    };
    const patch = docFromLines(lines);
    return { asked, binding: { model: () => ({ kinds: new Map([...kinds, ...more.map((kind) => [kind.id, kind] as const)]), patch, layout }), session } as unknown as CoreGraphBinding };
}

describe('a look at the mix', () => {
    it('says how loud everything is beside the rest, the loudest first, and what is silent', async () => {
        const { binding } = playing(
            ['node pad audio.sine', 'node bass audio.sine', 'node off audio.sine', 'node loose audio.sine', 'node sum audio.mix', 'node out audio.out', 'wire bass.audio -> sum.a', 'wire pad.audio -> sum.b', 'wire off.audio -> sum.c', 'wire sum.audio -> out.audio'],
            { 'pad.audio': 0.01, 'bass.audio': 0.1, 'off.audio': 0, 'sum.audio': 0.11 },
        );
        const { ok, summary } = await lookAtMix(binding, '', 0.6);
        expect(ok).toBe(true);
        expect(summary.split('\n').slice(1)).toEqual([
            'out -19.2, peak -19.2 (all that comes out there)',
            'What goes into it, the loudest first:',
            'bass -20.0, peak -20.0',
            'pad -40.0, peak -40.0',
            'Silent meanwhile: off.',
            'The song stands still: play it, then look again, to hear what it plays.',
        ]);
    });

    it('hears an instrument after the volume of its track, and a speaker after its own', async () => {
        const { binding, asked } = playing(
            ['node beat timeline.track', 'node drums audio.sine', 'node side audio.pan', 'node level audio.gain', 'node fx audio.delay', 'node out audio.out volume=2', 'wire beat.notes -> drums.notes', 'wire drums.audio -> side.audio', 'wire beat.pan -> side.pan', 'wire side.audio -> level.audio', 'wire beat.level -> level.gain', 'wire level.audio -> fx.audio', 'wire fx.audio -> out.audio'],
            { 'drums.audio': 0.5, 'level.audio': 0.1, 'fx.audio': 0.8 },
        );
        const { summary } = await lookAtMix(binding, '', 0.6);
        expect([...asked].sort()).toEqual(['fx.audio', 'level.audio']);
        expect(summary).toMatch(/\nfx -1\.9, peak -1\.9\nOn the way there, .*\ndrums -20\.0, peak -20\.0$/);
        expect(summary).toContain('\nout 4.1, peak 4.1 (all that comes out there, too loud: it is cut off above 0)');
    });

    it('does not wait where nothing sounds and no song plays', async () => {
        const { binding } = playing(['node pad audio.sine', 'node out audio.out', 'wire pad.audio -> out.audio'], { 'pad.audio': 0 });
        const from = performance.now();
        expect((await lookAtMix(binding, '', 60)).summary).toMatch(/^Nothing sounded for 0\.\d seconds\.\nSilent meanwhile: pad, out\.\nThe song stands still/);
        expect(performance.now() - from).toBeLessThan(5000);
    });

    it('goes into a group, and says so when there is none', async () => {
        const group = { ...kinds.get('audio.sine')!, id: 'group.1', patch: true, out: [{ ...kinds.get('audio.sine')!.out[0]!, inside: ['low.audio'] }] } as Kind;
        const { binding } = playing(['node synth group.1'], { 'synth/low.audio': 0.1, 'synth/high.audio': 0.2 }, { 'group.1': ['node low audio.sine', 'node high audio.sine'] }, [group]);
        expect((await lookAtMix(binding, 'synth', 0.6)).summary).toMatch(/loudest first:\nsynth\/low -20\.0, .*\nOn the way there, .*\nsynth\/high -14\.0, /);
        expect(await lookAtMix(binding, 'nobody', 0.6)).toMatchObject({ ok: false });
    });
});
