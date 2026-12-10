/**
 * The words of the diagnostic panels on the core, from the engine's answers.
 */

import { describe, expect, it } from 'vitest';
import { coreHealthView, coreReportLines, parseNotesLine, type CoreFacts } from '../coreHealth';
import { parseAudioLine } from '../coreLive';
import { CORE_AUDIO } from './diagnosticEngine';

const facts = (more: Partial<CoreFacts>): CoreFacts => ({
    status: 'live', audio: parseAudioLine(CORE_AUDIO), audioKnown: true, input: null, plugins: [], pluginLatency: 0, notes: null, kinds: null, ...more,
});

describe('the core’s health in words', () => {
    it('reads `notes`', () => {
        expect(parseNotesLine('taken=12 late=1 most_late_ms=2.5 waiting=3')).toEqual({ taken: 12, late: 1, mostLateMs: 2.5, waiting: 3 });
        expect(parseNotesLine('nonsense')).toBeNull();
    });

    it('never says healthy over a latency too long to play against', () => {
        const slow = parseAudioLine(CORE_AUDIO.replace('latency_ms=10.0', 'latency_ms=80.0').replace('underruns=2', 'underruns=0'))!;
        expect(coreHealthView(facts({ audio: slow }), '1.0').verdict).toMatchObject({ variant: 'danger', title: '80 ms is too much to play against' });
        const fine = parseAudioLine(CORE_AUDIO.replace('underruns=2', 'underruns=0'))!;
        expect(coreHealthView(facts({ audio: fine }), '1.0').verdict.variant).toBe('success');
    });

    it('judges the round trip when a sound input is open, and keeps the output row', () => {
        const fine = parseAudioLine(CORE_AUDIO.replace('underruns=2', 'underruns=0'))!;
        const input = { device: 'Mic', rate: 48000, channels: 1, latencyMs: 40, taken: 0, dropped: 0 };
        const view = coreHealthView(facts({ audio: fine, input }), '1.0');
        expect(view.verdict).toMatchObject({ variant: 'danger', title: '50 ms is too much to play against' });
        expect(view.rows.find((r) => r.label === 'Latency')).toMatchObject({ value: '10 ms (excellent)' });
        expect(view.rows.find((r) => r.label === 'Round trip')).toMatchObject({ value: '50 ms' });
    });

    it('says a stopped plugin, and a patch served with no card', () => {
        const fine = parseAudioLine(CORE_AUDIO.replace('underruns=2', 'underruns=0'))!;
        const stopped = { node: 'g', kind: 'clap.x', state: 'stopped' as const, latency: 0, late: 0, editor: false, confined: true, said: 'its host ended' };
        expect(coreHealthView(facts({ audio: fine, plugins: [stopped] }), '1.0').verdict.title).toBe('A plugin has stopped');
        const view = coreHealthView(facts({ audio: null }), '1.0');
        expect(view.verdict.title).toBe('The engine plays on no sound card');
        expect(view.rows.find((r) => r.label === 'Audio engine')).toMatchObject({ value: 'no output', status: 'idle' });
    });

    it('reports no sound card in a report as such, and nothing of a reason', () => {
        const lines = coreReportLines(facts({ audio: null, engine: { state: 'gave-up', patch: '/home/bob/x.oj', attempts: 5, reason: 'cannot read /home/bob/x.oj', safe: true } }));
        expect(lines).toContain('- Sound: no sound card');
        expect(lines).toContain('- Desktop engine: gave-up, gave up after 5 restarts, Safe Mode');
        expect(lines.join('\n')).not.toContain('bob');
    });
});
