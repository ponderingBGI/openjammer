/**
 * The words of the diagnostic panels on the core, from the engine's answers.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { countKinds, coreHealthView, parseNotesLine, readCoreFacts, type CoreFacts } from '../coreHealth';
import { parseAudioLine } from '../coreLive';
import type { Kind } from '../protocol';
import { CORE_AUDIO, connectAsPage, diagnosticEngine } from './diagnosticEngine';

const facts = (more: Partial<CoreFacts>): CoreFacts => ({
    status: 'live', audio: parseAudioLine(CORE_AUDIO), audioKnown: true, input: null, plugins: [], pluginLatency: 0, notes: null, kinds: null, ...more,
});

describe('the core’s health in words', () => {
    it('reads `notes`', () => {
        expect(parseNotesLine('taken=12 late=1 most_late_ms=2.5 waiting=3')).toEqual({ taken: 12, late: 1, mostLateMs: 2.5, waiting: 3 });
        expect(parseNotesLine('nonsense')).toBeNull();
    });

    it('counts shipped kinds, plugins and the rest apart', () => {
        const kind = (id: string, more: Partial<Kind>): [string, Kind] => [id, { id, dir: null, in: [], out: [], ...more }];
        const kinds = new Map([
            kind('audio.sine', { shipped: true }),
            kind('ctl.lfo', { shipped: true }),
            kind('clap.x', { plugin: { format: 'clap', id: 'x', name: 'X', vendor: 'V', instrument: false } as Kind['plugin'] }),
            kind('my.kind', {}),
        ]);
        expect(countKinds(kinds)).toEqual({ shipped: 2, plugins: 1, other: 1 });
    });

    it('counts the MIDI inputs found, and never calls a listed one open', async () => {
        // `notes` names an input whether or not a `midi.in` opened it, so
        // the count is of inputs found.
        const engine = diagnosticEngine();
        const base = engine.reply!;
        engine.reply = (line) => (line === 'notes' ? ['notes taken=0 late=0 most_late_ms=0.0 waiting=0', 'midi 1 "Keys"', 'midi 2 "(not open)"'] : base(line));
        const session = await connectAsPage(engine);
        const read = await readCoreFacts(session);
        session.close();
        expect(read.notes?.midiInputs).toBe(2);
        expect(coreHealthView(read, '1.0').rows.find((r) => r.label === 'Notes')?.hint).toBe('2 MIDI inputs found.');
        expect(read.notes?.midiNames).toEqual(['Keys', '(not open)']);
    });

    it("names the computer's own job that ran at the last gap", () => {
        const audio = parseAudioLine(`${CORE_AUDIO} job="snapper-cleanup.timer" job_gaps=1 job_at=1798116404886`)!;
        const { verdict, rows } = coreHealthView(facts({ audio }), '1.0');
        expect(verdict).toMatchObject({ variant: 'warning', title: 'The sound stopped while snapper-cleanup ran' });
        expect(rows.find((row) => row.label === 'Dropouts')?.hint).toContain('The last gap came while snapper-cleanup ran on this computer');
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
        // The null device plays nowhere: no latency verdict, even at 80 ms.
        const nowhere = parseAudioLine(CORE_AUDIO.replace('device="Scarlett 2i2 USB"', 'device="null"').replace('latency_ms=10.0', 'latency_ms=80.0'))!;
        expect(coreHealthView(facts({ audio: nowhere }), '1.0').verdict.title).toBe('The engine plays on no sound card');
        const view = coreHealthView(facts({ audio: null }), '1.0');
        expect(view.verdict.title).toBe('The engine plays on no sound card');
        expect(view.rows.find((r) => r.label === 'Audio engine')).toMatchObject({ value: 'no output', status: 'idle' });
    });

    describe('for the engine in a page', () => {
        afterEach(() => {
            window.history.replaceState(null, '', '/');
        });

        it('names the page, and gives advice a page can take', () => {
            window.history.replaceState(null, '', '/?core=web');
            const slow = parseAudioLine(CORE_AUDIO.replace('latency_ms=10.0', 'latency_ms=80.0').replace('underruns=2', 'underruns=0'))!;
            const verdict = coreHealthView(facts({ audio: slow }), '1.0').verdict;
            expect(verdict.detail).toContain('desktop app');
            expect(verdict.detail).not.toContain('Settings');
        });
    });
});
