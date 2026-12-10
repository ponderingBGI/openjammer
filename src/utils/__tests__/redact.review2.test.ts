/**
 * What a second review of the issue reporter found, each case reproduced
 * before the fix: names left at the end of a home path or URL-encoded, home
 * roots not matched, secrets in other shapes, patch names in other shapes,
 * a line that froze the page, HTML outside the log's fence, the user's or
 * patch's name masking ordinary words, hex words read as IPv6, the person's
 * file names, e-mail addresses and machine names.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { LogEntry } from '../../store/logStore';
import { redactText, redactValue, setKnownHome } from '../redact';
import { cleanReportText, hidePatch, reportParts, type ReportFacts } from '../reportParts';

const MASK = '«redacted»';
const clean = (s: string, patch?: string) => cleanReportText(s, { patch });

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
const entry = (message: string, more: Partial<LogEntry> = {}): LogEntry => ({ id: 1, ts: 0, level: 'Error', source: 'Ui', scope: 'console', message, ...more });
const body = (f: ReportFacts) => reportParts(f).flatMap((p) => p.lines).join('\n');

describe('item 1: no part of the name is left from a home folder', () => {
    const cases: Array<[raw: string, out: string]> = [
        ['C:\\Users\\John Smith', '~'],
        ['cwd: C:\\Users\\John Smith, ok', 'cwd: ~, ok'],
        ['home /home/mary ann', 'home ~'],
        ['file:///Users/John%20Smith/Music/x.fxp', 'file://~/Music/x.fxp'],
        ['asset://localhost/%2FUsers%2FJohn%20Smith%2Fx.fxp', 'asset://localhost/~%2Fx.fxp'],
    ];
    for (const [raw, out] of cases) {
        it(`at the end of a path or URL-encoded: ${raw}`, () => {
            expect(clean(raw)).toBe(out);
        });
    }

    for (const raw of ['file:///Users/John%20Smith/Music/x.fxp', 'asset://localhost/%2FUsers%2FJohn%20Smith%2Fx.fxp', 'John%20Smith', 'John_Smith', 'John wrote', 'Smith wrote']) {
        it(`with the real home known, in any encoding: ${raw}`, () => {
            setKnownHome('/Users/John Smith');
            expect(clean(raw)).not.toMatch(/John|Smith/);
        });
    }
});

describe('item 2: home roots are matched with the home unknown, and short names', () => {
    for (const raw of ['/var/home/alice/x', '/mnt/c/Users/alice/x', '\\\\server\\Users\\alice\\x', '/Volumes/Macintosh HD/Users/alice/x', '~alice/Music']) {
        it(`writes ${raw} from ~`, () => {
            const out = clean(raw);
            expect(out).not.toContain('alice');
            expect(out).toMatch(/^~[\\/]/);
        });
    }

    it('takes out a known name under three letters, in paths and as a word', () => {
        setKnownHome('/home/al');
        expect(clean('al used /home/al/x and /mnt/data/al/y')).toBe(`${MASK} used ~/x and /mnt/data/${MASK}/y`);
        setKnownHome('C:\\Users\\Jo');
        expect(clean('Jo-PC')).toBe(MASK);
    });
});

describe('item 3: secrets in other shapes', () => {
    // Made-up values. Token-shaped ones are written in pieces so that secret
    // scanners do not take this file for a leak.
    const leaks: Array<[name: string, raw: string, gone: string]> = [
        ['Authorization: Token', 'Authorization: Token abc123def456ghi', 'abc123def456ghi'],
        ['Authorization: ApiKey', 'authorization: ApiKey AbCdEf123456', 'AbCdEf123456'],
        ['Authorization: Bot', 'Authorization: Bot ' + 'MTk4NjIyNDgzNDcxOTI1MjQ4' + '.Cl2FMQ.' + 'ZnCjm1XVW7vRze4b7Cq4se7kKWs', 'ZnCjm1XVW7vRze4b7Cq4se7kKWs'],
        ['Authorization=Token', 'header Authorization=Token abc123', 'abc123'],
        ['an Authorization pair', '[("Authorization", "Token abc123")]', 'abc123'],
        ['a list after the label', 'token: ["abc123456789", "def"]', 'abc123456789'],
        ['the rest of a list after the label', 'token: ["abc123456789", "def"]', '"def"'],
        ['Some(...) after the label', 'api_key: Some("abc123xyz")', 'abc123xyz'],
        ['a list under a plural label', '"secrets": ["hunter2"]', 'hunter2'],
        ['a Rust struct', 'ApiKey { value: "abc123xyz" }', 'abc123xyz'],
        ['a PEM private key', '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAx1y2z3\nabcDEF0123456789+/abc\n-----END RSA PRIVATE KEY-----', 'MIIEowIBAAKCAQEAx1y2z3'],
        ['a PEM key with 64-letter lines', '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj\nMzEfYyjiWA4R4/M2bS1GB4t7NXp98C3SC6dVMvDuictGeurT8jNbvJZHtCSuYEvu\n-----END PRIVATE KEY-----', 'MzEfYyjiWA4R4'],
        ['a Rust Debug env pair', '("ANTHROPIC_API_KEY", "abc123xyz")', 'abc123xyz'],
        ['the provider key in a pair', '("OPENJAMMER_PROVIDER_KEY", "sk-abc")', 'sk-abc'],
        ['the provider key after spaces', 'OPENJAMMER_PROVIDER_KEY  abc123', 'abc123'],
        ['a Slack webhook', 'https://hooks.slack.com/' + 'services/T00000000/' + 'B00000000/' + 'XXXXXXXXXXXXXXXXXXXXXXXX', 'XXXXXXXXXXXXXXXXXXXXXXXX'],
        ['a Discord webhook', 'https://discord.com/api/' + 'webhooks/123456789012345678/' + 'abcDEFghiJKLmnoPQRstuVWXyz0123456789abcdEFGH', '123456789012345678'],
        ['a password-only URL', 'redis://:onlypass@localhost:6379', 'onlypass'],
        ['pass=', 'pass=hunter2', 'hunter2'],
        ['pw=', 'pw=hunter2', 'hunter2'],
        ['password and a space', 'password hunter2', 'hunter2'],
        ['password =>', 'password => "hunter2"', 'hunter2'],
        ['a bare GitLab token', 'glpat-' + 'xxxxxxxxxxxxxxxxxxxx', 'glpat-xxxx'],
        ['a bare npm token', 'npm_' + 'abcdefghijklmnopqrstuvwxyz0123456789', 'npm_abcdef'],
        ['a bare Hugging Face token', 'hf_' + 'abcdefghijklmnopqrstuvwxyzABCDEFGH', 'hf_abcdef'],
    ];
    for (const [name, raw, gone] of leaks) {
        it(`scrubs: ${name}`, () => {
            expect(redactText(raw)).not.toContain(gone);
            expect(clean(raw)).not.toContain(gone);
        });
    }

    it('masks log fields named pass, pw, bearer and creds', () => {
        expect(redactValue({ pass: 'hunter2', pw: 'hunter2', bearer: 'abc', creds: ['a', 'b'] })).toEqual({ pass: MASK, pw: MASK, bearer: MASK, creds: MASK });
    });

    it('keeps counts and words that only look like labels', () => {
        for (const safe of ['tokens: 12', 'token count 12', 'passed 12 tests', 'bypass=1', 'key=C#m']) expect(clean(safe)).toBe(safe);
    });
});

describe('item 4: the patch’s name in other shapes', () => {
    it('URL-encoded', () => {
        const patch = '/home/alice/proj/My Secret Song.oj';
        expect(clean('read /home/alice/proj/My%20Secret%20Song.oj', patch)).toBe('read <the patch>');
        expect(clean('My%20Secret%20Song.oj', patch)).toBe('<the patch>.oj');
    });

    it('joined by _', () => {
        expect(clean('Night_backup.oj autosave', 'C:\\Users\\bob\\Songs\\Night.oj')).toBe('<the patch>_backup.oj autosave');
    });

    it('under three letters: always as <name>.<ext>, and as a word', () => {
        expect(clean('{"file":"Jo.oj"} loaded; song Jo', '/home/al/Jo.oj')).toBe('{"file":"<the patch>.oj"} loaded; song <the patch>');
        const f = facts({
            engine: { status: 'live', protocol: 1, desktop: { state: 'gave-up', patch: '/home/al/Jo.oj', attempts: 5, reason: 'cannot read /home/al/Jo.oj (Jo): bad', safe: true }, health: { state: 'LIVE', reason: '' } },
            errors: { pluginFaults: [{ pluginName: 'Jo', kind: 'crash', count: 1 }], toasts: [], toastsLeftOut: 0 },
            logs: [entry('opened Jo at 10:00', { fields: { file: 'Jo.oj' } })],
        });
        expect(body(f)).not.toMatch(/\bJo\b/);
    });
});

describe('a long hostile line', () => {
    const N = 200_000;
    const rep = (s: string) => s.repeat(Math.ceil(N / s.length)).slice(0, N);
    const lines: Record<string, string> = {
        letters: rep('a'),
        labels: rep('token'),
        keyish: rep('a_key'),
        backslashes: rep('\\'),
        quotes: `token="${rep('\\a')}`,
        mixed: rep('C:\\\\Users\\\\a b token=x "apiKey": 1.2.3.4 fe80::1 '),
    };
    for (const [name, line] of Object.entries(lines)) {
        it(`is cleaned in well under two seconds: 200 KB of ${name}`, () => {
            const start = performance.now();
            const out = cleanReportText(line, { patch: '/home/x/Song Name.oj' });
            expect(performance.now() - start).toBeLessThan(1500);
            expect(out.length).toBeLessThan(5000);
        });
    }
});

describe('recent errors cannot hide the issue or render HTML', () => {
    it('escapes a logged <!--, <img> and <details> outside the log’s fence', () => {
        const f = facts({ logs: [entry('bad <!-- hide <img src=x onerror=alert(1)> <details>')] });
        const errors = reportParts(f).find((p) => p.id === 'errors')!.lines.join('\n');
        expect(errors).not.toMatch(/<!--|<img|<details/);
        expect(errors).toContain('&lt;!-- hide &lt;img');
    });
});

describe('the user’s and the patch’s name do not mask the report’s own words', () => {
    it('keeps a user named max or audio as a word, and masks it in paths and machine names', () => {
        setKnownHome('/home/max');
        expect(clean('max latency 10 ms')).toBe('max latency 10 ms');
        expect(clean('max-PC and /mnt/data/max/x')).toBe(`${MASK} and /mnt/data/${MASK}/x`);
        setKnownHome('/home/audio');
        expect(clean('Audio: 48000 Hz')).toBe('Audio: 48000 Hz');
    });

    it('keeps a patch named audio as a word, and hides it as a file', () => {
        expect(clean('audio: 48000 Hz; saved audio.oj', '/home/alice/projects/audio.oj')).toBe('audio: 48000 Hz; saved <the patch>.oj');
    });

    it('still masks a name that is no word of the report', () => {
        setKnownHome('/home/quinn');
        expect(clean('quinn said hi')).toBe(`${MASK} said hi`);
        expect(hidePatch('Zephyrine is done', '/x/Zephyrine.oj')).toBe('<the patch> is done');
    });
});

describe('IPv6, e-mail and machine names', () => {
    it('leaves hex words with :: alone', () => {
        for (const safe of ['dead::beef', 'a::b', 'C::D', 'cafe::1', 'ratio 1::2', 'aa:bb::cc']) expect(clean(safe)).toBe(safe);
        expect(clean('peer fe80::1 and 2001:db8::1')).toBe(`peer ${MASK} and ${MASK}`);
    });

    it('masks e-mail addresses and .local and -PC machine names', () => {
        for (const raw of ['mail alice@example.com', 'host alice-laptop.local', 'machine ALICE-PC', 'Alices-MacBook-Pro.local']) {
            expect(clean(raw).toLowerCase()).not.toContain('alice');
        }
    });
});

describe('the person’s sample file names', () => {
    const messages = [
        '[Library] Waveform failed for Drums/My Kick.wav: {"name":"EncodingError"}',
        '[Library] Failed to process Drums/My Kick.wav: {"name":"Error"}',
        'Failed to parse metadata for My Kick.wav: {"name":"Error"}',
        '[ProjectStore] Blocked potentially unsafe audio file path: ../My Kick.wav',
    ];
    for (const message of messages) {
        it(`stay out of the report: ${message.slice(0, 40)}`, () => {
            const out = body(facts({ logs: [entry(message, { level: 'Warn' })] }));
            expect(out).not.toContain('Kick');
            expect(out).toContain('<a file>');
        });
    }

    it('become <a file> anywhere in a line', () => {
        expect(clean('loaded ~/Samples/Drum Loops/Fat Beat 120.wav and take2.flac')).toBe('loaded ~/Samples/Drum Loops/<a file> and <a file>');
    });
});
