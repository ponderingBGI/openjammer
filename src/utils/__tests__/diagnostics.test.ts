/**
 * The issue body and its link: the parts kept, in order, cleaned; the link
 * carries exactly the body; a body too long for a link goes by the clipboard.
 */

import { describe, expect, it } from 'vitest';
import { buildIssueReport, githubIssueUrl, MAX_ISSUE_URL, PASTE_BODY } from '../diagnostics';
import type { ReportPart } from '../reportParts';

const part = (id: ReportPart['id'], name: string, lines: string[]): ReportPart => ({ id, name, lines });

describe('buildIssueReport', () => {
    it('puts the person’s words, then each kept part, and links exactly that body', () => {
        const r = buildIssueReport({
            title: 'crash on load',
            whatHappened: 'it broke',
            parts: [part('app', 'App', ['- OpenJammer: 1.0.0 (stable)']), part('audio', 'Audio', ['- Output: “Scarlett”'])],
        });
        expect(r.body.indexOf('## What happened')).toBeLessThan(r.body.indexOf('## App'));
        expect(r.body.indexOf('## App')).toBeLessThan(r.body.indexOf('## Audio'));
        expect(r.body).toContain('it broke');
        expect(r.long).toBe(false);
        expect(r.url.startsWith('https://github.com/PonderingBGI/openjammer/issues/new?')).toBe(true);
        const q = new URL(r.url).searchParams;
        expect(q.get('title')).toBe('crash on load');
        expect(q.get('body')).toBe(r.body);
    });

    it('carries no part when none is kept', () => {
        const r = buildIssueReport({ title: 't', whatHappened: 'x', parts: [] });
        expect(r.body).not.toMatch(/^## (?!What happened)/m);
    });

    it('cleans what the person types: keys out, home paths from ~', () => {
        const r = buildIssueReport({ title: 'open /home/milo/a.oj', whatHappened: 'my key is sk-abcdef123456 at C:\\Users\\milo\\x', parts: [] });
        expect(r.body).not.toContain('sk-abcdef123456');
        expect(r.body).toContain('~\\x');
        expect(r.title).toBe('open ~/a.oj');
    });

    it('sends a body too long for a link by the clipboard: the link asks for it to be pasted', () => {
        const lines = Array.from({ length: 400 }, (_, i) => `- line ${i} ${'x'.repeat(40)}`);
        const r = buildIssueReport({ title: 't', whatHappened: '', parts: [part('log', 'Log', lines)] });
        expect(r.long).toBe(true);
        expect(r.url.length).toBeLessThan(MAX_ISSUE_URL);
        expect(new URL(r.url).searchParams.get('body')).toBe(PASTE_BODY);
        expect(r.body).toContain('line 399');
    });

    it('falls back to a default title when blank', () => {
        const r = buildIssueReport({ title: '   ', whatHappened: '', parts: [] });
        expect(r.title).toBe('OpenJammer issue report');
    });
});

describe('githubIssueUrl', () => {
    it('encodes title + body as query params', () => {
        const url = githubIssueUrl('a b&c', 'body #1');
        const u = new URL(url);
        expect(u.pathname).toBe('/PonderingBGI/openjammer/issues/new');
        expect(u.searchParams.get('title')).toBe('a b&c');
        expect(u.searchParams.get('body')).toBe('body #1');
    });
});
