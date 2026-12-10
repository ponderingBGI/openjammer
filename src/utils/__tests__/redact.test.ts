/**
 * Secret-corpus redaction test (L5). A maintained corpus of strings that MUST be
 * scrubbed before anything is attached to a public GitHub issue. A regression
 * here is a real secret-leak risk, so the corpus errs toward over-coverage.
 */

import { describe, expect, it } from 'vitest';
import { redactText, redactValue, SECRET_ENV_VARS, setKnownHome } from '../redact';

const MASK = '«redacted»';

describe('redactText — secrets are scrubbed', () => {
    // Each case: a raw string, and a substring that MUST NOT survive redaction.
    const leaks: { name: string; raw: string; mustNotContain: string }[] = [
        {
            name: 'OpenAI sk- key',
            raw: 'using key sk-ABCDEF1234567890abcdef',
            mustNotContain: 'sk-ABCDEF1234567890abcdef',
        },
        {
            name: 'Anthropic sk-ant- key',
            raw: 'Authorization failed for sk-ant-api03-Xy12_-Zz',
            mustNotContain: 'sk-ant-api03-Xy12_-Zz',
        },
        {
            name: 'Bearer token',
            raw: 'Authorization: Bearer eyJhbGciOi.JIUzI1NiJ9.abc-_123',
            mustNotContain: 'eyJhbGciOi.JIUzI1NiJ9.abc-_123',
        },
        {
            name: 'OPENJAMMER_PROVIDER_KEY env var',
            raw: 'spawn env OPENJAMMER_PROVIDER_KEY=super-secret-value-123',
            mustNotContain: 'super-secret-value-123',
        },
        {
            name: 'OPENJAMMER_AI_KEY_VAR env var',
            raw: 'OPENJAMMER_AI_KEY_VAR: my-key-name-leak',
            mustNotContain: 'my-key-name-leak',
        },
        {
            name: 'labelled api_key',
            raw: 'config { api_key: "hunter2secret", port: 8080 }',
            mustNotContain: 'hunter2secret',
        },
        {
            name: 'labelled password',
            raw: 'login password=p@ssw0rd! ok',
            mustNotContain: 'p@ssw0rd!',
        },
        {
            name: 'labelled token',
            raw: 'token=ghp_0123456789abcdefABCDEF',
            mustNotContain: 'ghp_0123456789abcdefABCDEF',
        },
        {
            name: 'Windows home dir username',
            raw: 'failed to open C:\\Users\\miloPresedo\\AppData\\file.wav',
            mustNotContain: 'miloPresedo',
        },
        {
            name: 'macOS home dir username',
            raw: 'sample at /Users/milo/Music/loop.wav not found',
            mustNotContain: '/Users/milo/',
        },
        {
            name: 'Linux home dir username',
            raw: 'reading /home/milo/.config/openjammer',
            mustNotContain: '/home/milo/',
        },
        {
            name: 'LAN peer IPv4',
            raw: 'peer joined from 192.168.1.42:9000',
            mustNotContain: '192.168.1.42',
        },
        {
            name: 'bare GitHub PAT (ghp_)',
            raw: 'git push failed: ghp_0123456789ABCDEFabcdef0123456789AAAA',
            mustNotContain: 'ghp_0123456789ABCDEFabcdef0123456789AAAA',
        },
        {
            name: 'bare fine-grained GitHub PAT (github_pat_)',
            raw: 'token github_pat_11ABCDEFG0123456789_abcdefghijklmnop here',
            mustNotContain: 'github_pat_11ABCDEFG0123456789_abcdefghijklmnop',
        },
        {
            name: 'bare AWS access key id (AKIA)',
            raw: 'aws creds AKIAIOSFODNN7EXAMPLE rotated',
            mustNotContain: 'AKIAIOSFODNN7EXAMPLE',
        },
        {
            name: 'bare Google API key (AIza)',
            raw: 'maps key AIzaSyD-1234567890abcdefghijklmnopqrstu loaded',
            mustNotContain: 'AIzaSyD-1234567890abcdefghijklmnopqrstu',
        },
        {
            name: 'bare Slack token (xoxb-)',
            raw: 'slack xoxb-1234567890-ABCDEFabcdef connected',
            mustNotContain: 'xoxb-1234567890-ABCDEFabcdef',
        },
    ];

    for (const { name, raw, mustNotContain } of leaks) {
        it(`scrubs: ${name}`, () => {
            const out = redactText(raw);
            expect(out).not.toContain(mustNotContain);
            expect(out).toContain(MASK);
        });
    }

    it('pins the redactor to the verified ai.rs env-var names', () => {
        expect(SECRET_ENV_VARS).toContain('OPENJAMMER_PROVIDER_KEY');
        expect(SECRET_ENV_VARS).toContain('OPENJAMMER_AI_KEY_VAR');
    });

    it('keeps the path STRUCTURE while scrubbing only the user segment', () => {
        const out = redactText('C:\\Users\\milo\\AppData\\Roaming\\openjammer');
        // The directory structure stays useful; only the identifying user is gone.
        expect(out).toContain('C:\\Users\\');
        expect(out).toContain('\\AppData\\Roaming\\openjammer');
        expect(out).not.toContain('milo');
    });

    it('preserves loopback addresses (useful, non-identifying)', () => {
        expect(redactText('bound to 127.0.0.1:48000')).toContain('127.0.0.1');
    });

    it('leaves harmless diagnostic text untouched', () => {
        const safe = 'engine started: 48000 Hz, 64-frame buffer, 2 channels';
        expect(redactText(safe)).toBe(safe);
    });

    it('does not over-clip ordinary ids/hashes (the token formats are prefix-specific)', () => {
        // A git short sha, a 40-char hex digest, and a UUID carry no secret-token
        // prefix (ghp_/AKIA/AIza/xox/sk-), so they survive intact — they are useful
        // diagnostics, not secrets.
        for (const id of [
            'commit a1b2c3d',
            'sha256 da39a3ee5e6b4b0d3255bfef95601890afd80709',
            'session 550e8400-e29b-41d4-a716-446655440000',
        ]) {
            expect(redactText(id)).toBe(id);
        }
    });
});

describe('redactValue — recursive scrub of structured fields', () => {
    it('scrubs string values nested in objects and arrays', () => {
        const fields = {
            note: 'normal',
            path: '/Users/milo/x.wav',
            nested: { auth: 'token=abcdEFGH1234' },
            list: ['ok', 'sk-deadbeef0000', 42, true],
        };
        const out = redactValue(fields) as typeof fields;
        expect(out.note).toBe('normal');
        expect(out.path).not.toContain('/Users/milo/');
        expect(out.nested.auth).not.toContain('abcdEFGH1234');
        expect((out.list as unknown[])[1]).toBe(MASK);
        // Non-string scalars pass through unchanged.
        expect((out.list as unknown[])[2]).toBe(42);
        expect((out.list as unknown[])[3]).toBe(true);
    });
});

describe('redactText — what a review found', () => {
    // Each hostile string, and what must not survive it.
    const leaks: Array<[name: string, raw: string, gone: string]> = [
        ['a space in the user folder', 'C:\\Users\\John Smith\\Music\\x.wav', 'Smith'],
        ['a space in a macOS user folder', '/Users/john smith/x', 'smith'],
        ['an apostrophe in the user folder', "/home/o'brien/x.wav", 'brien'],
        ['an escaped Windows path', 'escaped C:\\\\Users\\\\alice\\\\AppData', 'alice'],
        ['a lower-case Windows path', 'c:\\users\\alice\\x', 'alice'],
        ['a URL-encoded Unix path', 'url %2Fhome%2Falice%2Fx', 'alice'],
        ['a URL-encoded Windows path', 'C%3A%5CUsers%5Calice', 'alice'],
        ['a file URL', 'file:///home/alice/x.wav', 'alice'],
        ['a Windows file URL', 'file:///C:/Users/alice/x.wav', 'alice'],
        ['a long Windows path', '\\\\?\\C:\\Users\\alice\\x', 'alice'],
        ['Documents and Settings', 'home C:\\Documents and Settings\\alice\\x', 'alice'],
        ['query keys', 'https://api.x.com/v1?access_token=abcdef1234567890&client_secret=zzzz9999yyyy', 'abcdef1234567890'],
        ['a second query key', 'https://api.x.com/v1?access_token=abcdef1234567890&client_secret=zzzz9999yyyy', 'zzzz9999yyyy'],
        ['a bare key in a query', 'GET /x?key=AbCdEf0123456789xyz', 'AbCdEf0123456789xyz'],
        ['NAME_API_KEY=', 'ANTHROPIC_API_KEY=abc123def456ghi', 'abc123def456ghi'],
        ['NAME_TOKEN=', 'GITHUB_TOKEN=abc123def456ghi', 'abc123def456ghi'],
        ['NAME_PASSWORD=', 'MY_PASSWORD=hunter2hunter2', 'hunter2hunter2'],
        ['Basic auth', 'Authorization: Basic dXNlcjpwYXNzd29yZA==', 'dXNlcjpwYXNzd29yZA'],
        ['user:pass@host', 'https://bob:hunter2@example.com/x', 'hunter2'],
        ['the user of user:pass@host', 'https://bob:hunter2@example.com/x', 'bob'],
        ['a JSON field named like a key', '{"apiKey":"abcdef1234567890"}', 'abcdef1234567890'],
        ['a quoted value with a space', 'token: "abc def"', 'abc def'],
        ['a long hex run', 'hex 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08', '9f86d081884c7d659a2feaa0c55ad015'],
        ['a long base64 run', 'b64 QWxhZGRpbjpvcGVuIHNlc2FtZQQWxhZGRpbjpvcGVuIHNlc2FtZQ==', 'QWxhZGRpbjpvcGVu'],
        ['a link-local IPv6', 'peer fe80::1ff:fe23:4567:890a joined', 'fe80::1ff'],
        ['a global IPv6', 'peer 2001:db8::1 joined', '2001:db8'],
        ['the engine door word', 'ws://127.0.0.1:9000/?word=s3cr3tw0rd', 's3cr3tw0rd'],
        ['a JWT', 'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc123', 'eyJhbGciOiJIUzI1NiJ9'],
        ['sk_live_', 'sk_live_abcdef1234567890', 'abcdef1234567890'],
        ['rk_test_', 'restricted rk_test_abcdef1234567890', 'abcdef1234567890'],
    ];
    for (const [name, raw, gone] of leaks) {
        it(`scrubs: ${name}`, () => {
            expect(redactText(raw)).not.toContain(gone);
            expect(redactText(raw, { home: 'tilde' })).not.toContain(gone);
        });
    }

    it('writes every shape of a home folder from ~ when asked', () => {
        expect(redactText('C:\\Users\\John Smith\\Music\\x.wav', { home: 'tilde' })).toBe('~\\Music\\x.wav');
        expect(redactText('file:///C:/Users/alice/x.wav', { home: 'tilde' })).toBe('file:///~/x.wav');
        expect(redactText('/root/x', { home: 'tilde' })).toBe('~/x');
        expect(redactText('/srv/users/x and /tmp/home/y')).toBe('/srv/users/x and /tmp/home/y');
    });

    it('takes out the real home folder and the user’s name once known', () => {
        setKnownHome('/var/lib/people/zoe-marie');
        try {
            expect(redactText('open /var/lib/people/zoe-marie/x.wav by zoe-marie', { home: 'tilde' })).toBe('open ~/x.wav by «redacted»');
        } finally {
            setKnownHome(null);
        }
    });

    it('keeps what makes a report useful: build ids, commits, hashes, kinds, times, musical keys', () => {
        for (const safe of [
            'build 023813f6d8',
            'commit 5549a18e0d6b1b2f0c3a4d5e6f708192a3b4c5d6',
            'blob:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08:kick.wav',
            'kind clap.org.openjammer.test.gain',
            '17:47:10.539 Warn core: oj::engine std::vector',
            'key=C minor',
            '~/Music/Loops2024/BassLineTakesForTheNewSongOfTheYear/x.wav',
            'peer ::1 loopback',
        ]) {
            expect(redactText(safe)).toBe(safe);
        }
    });

    it('masks a field whose key name says it is a secret, whatever its value', () => {
        const out = redactValue({ apiKey: 'plainvalue', password: 12345, nested: { client_secret: 'x' }, keyCount: 3, path: 'C:\\Users\\alice\\x' }, { home: 'tilde' }) as Record<string, unknown>;
        expect(out.apiKey).toBe(MASK);
        expect(out.password).toBe(MASK);
        expect((out.nested as Record<string, unknown>).client_secret).toBe(MASK);
        expect(out.keyCount).toBe(3);
        expect(out.path).toBe('~\\x');
    });
});
