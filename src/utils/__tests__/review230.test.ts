/**
 * What the first review of PR 230 found in the report's cleaning and parts,
 * each case reproduced before its fix.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { CoreSession } from '../../core/CoreSession';
import type { Kind } from '../../core/protocol';
import type { LogEntry } from '../../store/logStore';
import { HINTS } from '../../hints';
import { buildIssueReport, MAX_TITLE } from '../diagnostics';
import { redactText, setKnownHome } from '../redact';
import { corePatchShape } from '../reportGather';
import { cleanReportText, reportParts, type ReportFacts } from '../reportParts';

afterEach(() => setKnownHome(null));

function facts(more: Partial<ReportFacts> = {}): ReportFacts {
    return {
        app: { version: '1', build: null, channel: 'stable', desktop: true, core: true, executor: 'x', installKind: null, updateChannel: null },
        system: { os: 'Linux', arch: null, userAgent: 'ua', crossOriginIsolated: true, cores: 4, memoryGb: 8, language: 'en' },
        engine: { status: 'live', protocol: 1, health: { state: 'LIVE', reason: '' } },
        heard: null,
        kinds: null,
        installed: [],
        patch: { nodes: 1, wires: 0, used: [], ownNodes: 1, ownKinds: 1 },
        settings: { lowLatency: true, lowLatencyChosen: false, latencyHint: null, chosenLatencyMs: null, chosenRate: null, chosenOutput: null, chosenInput: null, keyboardMode: 1 },
        errors: { pluginFaults: [], toasts: [], toastsLeftOut: 0 },
        logs: [],
        ...more,
    };
}
const entry = (message: string, more: Partial<LogEntry> = {}): LogEntry => ({ id: 1, ts: 0, level: 'Warn', source: 'Ui', scope: 'console', message, ...more });
const part = (f: ReportFacts, id: string) => reportParts(f).find((p) => p.id === id)!.lines;
const body = (f: ReportFacts) => reportParts(f).flatMap((p) => p.lines).join('\n');

describe('4878033554: a labelled value longer than the bounded match', () => {
    const long = (unit: string) => unit.repeat(600);
    const cases: Array<[name: string, raw: string, gone: string]> = [
        ['a long quoted token', `token="${long('g7h8')}"`, 'g7h8g7h8'],
        ['a long list', `token: [${'"x1y2",'.repeat(300)}]`, 'x1y2'],
        ['a long Some(...)', `api_key: Some("${long('q9')}")`, 'q9q9'],
        ['a long pair value', `("ANTHROPIC_API_KEY", "${long('z8')}")`, 'z8z8'],
        ['a long provider key', `OPENJAMMER_PROVIDER_KEY="${long('w7')}"`, 'w7w7'],
    ];
    for (const [name, raw, gone] of cases) {
        it(`is not left in: ${name}`, () => {
            expect(raw.length).toBeLessThan(4000);
            expect(redactText(raw)).not.toContain(gone);
            expect(cleanReportText(raw)).not.toContain(gone);
        });
    }
});

describe('4878033596: a secret’s label named like the patch or the user', () => {
    it('masks the value of a label that is also the patch’s name', () => {
        expect(cleanReportText('token=plainvalue1', { patch: '/home/alice/Token.oj' })).not.toContain('plainvalue1');
        expect(cleanReportText('password: hunter2x', { patch: '/home/alice/Password.oj' })).not.toContain('hunter2x');
        expect(cleanReportText('open /home/alice/Token.oj', { patch: '/home/alice/Token.oj' })).toBe('open <the patch>');
    });

    it('masks the value of a label that is also the user’s name', () => {
        setKnownHome('/home/token');
        expect(cleanReportText('token=plainvalue1')).not.toContain('plainvalue1');
    });
});

describe('4878033534: the Recent errors hint', () => {
    it('says it carries warning and error log lines', () => {
        expect(HINTS.reportErrors.explain).toMatch(/log/i);
    });
});

describe('4878033546: the title limit', () => {
    it('does not split an emoji', () => {
        const r = buildIssueReport({ title: `${'a'.repeat(254)}😀xyz`, whatHappened: '', parts: [] });
        expect(r.title.length).toBeLessThanOrEqual(MAX_TITLE);
        expect(r.title).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
        expect(new URL(r.url).searchParams.get('title')).not.toContain('�');
    });
});

describe('4878033567: kinds of the person’s own', () => {
    const kind = (id: string, more: Partial<Kind> = {}): Kind => ({ id, dir: null, in: [], out: [], ...more });

    it('are counted as distinct kinds, never named', () => {
        const session = {
            kinds: new Map([['osc.sine', kind('osc.sine', { shipped: true })], ['my.a', kind('my.a')], ['my.b', kind('my.b')]]),
            patch: {
                nodes: new Map([
                    ['a', { kind: 'osc.sine', sets: new Map() }],
                    ['b', { kind: 'my.a', sets: new Map() }],
                    ['c', { kind: 'my.b', sets: new Map() }],
                ]),
                wires: new Map(),
            },
        } as unknown as CoreSession;
        const shape = corePatchShape(session)!;
        expect(shape.ownKinds).toBe(2);
        expect(JSON.stringify(shape)).not.toContain('my.');
        expect(part(facts({ patch: shape }), 'patch')).toContain('- Kinds used: 3');
    });
});

describe('4878033581: the library’s summary of failed files', () => {
    it('keeps the count and leaves out the names', () => {
        const message = '[Library] 1 files failed to process: [{"file":"Morning Take.wav","error":"bad"}]';
        const f = facts({ logs: [entry(message, { fields: { detail: [{ file: 'Morning Take.wav', error: 'bad' }] } })] });
        expect(body(f)).not.toContain('Morning');
        expect(body(f)).toContain('[Library] 1 files failed to process');
    });
});

describe('4878033605: the log’s fence', () => {
    it('is sized after cleaning, and never cut', () => {
        const lines = part(facts({ logs: [entry('`'.repeat(5000))] }), 'log');
        expect(lines[0]).toBe('```');
        expect(lines.at(-1)).toBe('```');
    });
});

describe('4878033490: the home folder could not be read in the desktop app', () => {
    it('leaves out the log lines, says so, and keeps the rest', () => {
        const f = facts({ homeUnknown: true, logs: [entry('quinn opened the mixer')], errors: { pluginFaults: [{ pluginName: 'Verb', kind: 'crash', count: 1 }], toasts: [], toastsLeftOut: 0 } });
        expect(body(f)).not.toContain('quinn');
        expect(part(f, 'log').join('\n')).toContain('left out: the home folder could not be read');
        expect(part(f, 'errors').join('\n')).toContain('- Plugin “Verb”: crash ×1');
        expect(part(f, 'errors').join('\n')).toContain('left out: the home folder could not be read');
    });
});

describe('4878033490, round 2: every free-text field when the home folder could not be read', () => {
    const unread = (homeUnknown: boolean) =>
        facts({
            homeUnknown,
            engine: { status: 'closed', protocol: 1, detail: 'closed by quinn', desktop: { state: 'gave-up', patch: '/x/y.oj', attempts: 5, reason: 'cannot read /data/quinn/z', safe: false }, health: { state: 'LIVE', reason: '' } },
            heard: {
                audio: null,
                audioKnown: true,
                input: null,
                devices: null,
                notes: null,
                plugins: [{ node: 'n', kind: 'vst3.x', state: 'stopped', latency: 0, late: 0, editor: false, confined: false, said: 'quinn crashed it', name: 'Verb', format: 'vst3' }],
                pluginLatency: 0,
            },
        });

    it('leaves out the engine’s connection detail, and says so', () => {
        const t = part(unread(true), 'engine').join('\n');
        expect(t).not.toContain('quinn');
        expect(t).toContain('- Engine: the core, protocol 1, closed (left out: the home folder could not be read)');
    });

    it('leaves out the desktop engine’s reason in Recent errors, and says so', () => {
        const t = part(unread(true), 'errors').join('\n');
        expect(t).not.toContain('quinn');
        expect(t).toContain('- Engine gave up: (reason left out: the home folder could not be read)');
    });

    it('leaves out what a stopped plugin said, keeps its name, and says so', () => {
        const t = part(unread(true), 'plugins').join('\n');
        expect(t).not.toContain('quinn');
        expect(t).toContain('  - “Verb” (vst3): stopped: (left out: the home folder could not be read)');
    });

    it('keeps them all when the home folder was read', () => {
        const all = body(unread(false));
        for (const text of ['closed by quinn', 'cannot read /data/quinn/z', 'quinn crashed it']) expect(all).toContain(text);
    });
});
