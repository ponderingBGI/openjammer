/**
 * Redaction for the one-click issue reporter (L5).
 *
 * The diagnostic snapshot itself is built fail-CLOSED — `diagnostics.ts` only
 * ever includes an ALLOWLIST of known-safe fields, so no secret can leak through
 * it by construction. This module is the second line of defence for the part we
 * do NOT control: the attached DevLog tail, whose free-form messages + structured
 * fields are produced all over the app and could incidentally carry a secret, a
 * home-directory path, or a LAN peer address. Every string that goes into a
 * report passes through {@link redactText} first.
 *
 * The patterns are pinned to the VERIFIED secret-handling anchor on the native
 * side: `src-tauri/src/ai.rs` forwards the single provider key under the env var
 * named by `OPENJAMMER_AI_KEY_VAR` (default `OPENJAMMER_PROVIDER_KEY`), so those
 * exact names are redacted here. We also scrub the generic shapes a leak most
 * often takes (labelled key/token/secret assignments, `Bearer` headers, `sk-…`
 * provider keys), home-dir path prefixes, and IPv4 addresses (LAN peers).
 *
 * Home folders are matched in every shape a path takes in a log: any case,
 * spaces and apostrophes in the user's folder, escaped (`\\`) and URL-encoded
 * separators, `Documents and Settings`, `file:///`. When the app knows the
 * real home folder ({@link setKnownHome}) it and the user's name go too.
 *
 * Redaction is intentionally conservative-to-over-redact: a false positive
 * (scrubbing something harmless) is acceptable; a false negative (leaking a
 * secret into a public GitHub issue) is not.
 */

/** The single placeholder every redaction collapses to, so the output is obvious. */
const MASK = '«redacted»';

/**
 * The provider-key env-var names from `src-tauri/src/ai.rs` (`stripped_env`): the
 * key is forwarded under the var named by `OPENJAMMER_AI_KEY_VAR`, defaulting to
 * `OPENJAMMER_PROVIDER_KEY`. Pinned here so the redactor tracks that anchor.
 */
export const SECRET_ENV_VARS = ['OPENJAMMER_PROVIDER_KEY', 'OPENJAMMER_AI_KEY_VAR'] as const;

type Replacer = (match: string, ...groups: string[]) => string;

/** How a home folder is written: its user segment masked (the default), or the whole home as `~`. */
export interface RedactOptions {
    home?: 'mask' | 'tilde';
}

// A path separator as logs write it: `/`, one or more `\` (escaped in JSON or
// Rust's Debug), or URL-encoded.
const SEP = String.raw`(?:\\+|/|%2[fF]|%5[cC])`;
// The user's folder: up to the next separator (spaces and apostrophes are
// allowed in it), or, at the end of a path, up to the next space.
const SEG = String.raw`(?:[^\\/\r\n"<>|*?%]{1,64}?(?=${SEP})|[^\\/\s"'<>|%]+)`;
// `C:\Users\`, `c:/users/`, `C%3A%5CUsers%5C`, `C:\Documents and Settings\`.
const WIN_HOME = String.raw`[a-z](?::|%3[aA])${SEP}(?:users|documents and settings)${SEP}`;
// `/home/`, `/Users/` at the start of a path (not `/srv/users/`).
const UNIX_HOME = String.raw`(?<![\w.~-])${SEP}(?:users|home)${SEP}`;
const HOME_RE = () => new RegExp(String.raw`(${WIN_HOME}|${UNIX_HOME})(${SEG})`, 'gi');
const ROOT_RE = /(?<![\w.~-])\/root(?=\/|\s|$|["')\]])/g;

let knownHome: { home: RegExp; user: RegExp | null } | null = null;

function escapeRe(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Tell the redactor the real home folder (from the desktop app), so it and
 * the user's name are taken out wherever they appear, in any shape. A name
 * shorter than three letters is left alone: it would take out ordinary words.
 */
export function setKnownHome(home: string | null): void {
    const trimmed = home?.replace(/[\\/]+$/, '') ?? '';
    if (!trimmed) {
        knownHome = null;
        return;
    }
    const parts = trimmed.split(/[\\/]+/);
    const user = parts[parts.length - 1] ?? '';
    const pattern = parts.map(escapeRe).join(SEP);
    knownHome = {
        home: new RegExp(pattern, 'gi'),
        user: user.length >= 3 ? new RegExp(`(?<![\\w])${escapeRe(user)}(?![\\w])`, 'gi') : null,
    };
}

function homes(text: string, how: 'mask' | 'tilde'): string {
    let out = text;
    if (knownHome) out = out.replace(knownHome.home, how === 'tilde' ? '~' : MASK);
    out = out.replace(HOME_RE(), (_m, prefix: string) => (how === 'tilde' ? '~' : prefix + MASK));
    if (how === 'tilde') out = out.replace(ROOT_RE, '~');
    if (knownHome?.user) out = out.replace(knownHome.user, MASK);
    return out;
}

// Label words whose value is a secret: `api_key=`, `GITHUB_TOKEN=`,
// `"apiKey":`, `?access_token=`, `client_secret:`, `MY_PASSWORD=`, the
// engine's door `word=`. Matched inside longer names too, so no `\b` before.
const SECRET_LABEL = String.raw`[A-Za-z0-9_-]*?(?:api[_-]?key|access[_-]?key|private[_-]?key|secret|token|password|passwd|pwd|passphrase|credentials?|cookie|session[_-]?id|signature|auth(?:[_-]?token)?|word)`;
// A generic `key` label (`?key=`, `"key":`) only masks a value of eight or more
// characters, so a musical `key=C` stays.
const KEY_LABEL = String.raw`(?:[A-Za-z0-9_-]*?[_-])?key`;
const VALUE = String.raw`(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^\s"'<>,;&}\]]+)`;

/** The mask, in the same quotes the value had, so JSON stays JSON. */
function quoteLike(value: string, mask: string): string {
    const q = value[0] === '"' || value[0] === "'" ? value[0] : '';
    return `${q}${mask}${q}`;
}

/** Whether a field's key name says its value is a secret. */
export function isSecretKey(name: string): boolean {
    return /(?:(?:api|access|private|provider|secret)[_-]?keys?|secret|token|passw(?:or)?d|pwd|passphrase|credential|cookie|session[_-]?id|signature|^auth|authorization|^key$|^word$)/i.test(name);
}

// Ordered (pattern, replacer) rules. Applied in sequence; earlier, more specific
// rules run before broader ones.
const RULES: readonly { re: RegExp; fn: Replacer }[] = [
    // The verified provider-key env vars, in `NAME=value` / `NAME: value` form.
    {
        re: new RegExp(`\\b(${SECRET_ENV_VARS.join('|')})\\s*[=:]\\s*\\S+`, 'gi'),
        fn: (_m, p1) => `${p1}=${MASK}`,
    },

    // `scheme://user:pass@host` -> the user and the password both.
    { re: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi, fn: (_m, p1) => `${p1}${MASK}@` },

    // `Authorization: Bearer <jwt>`, bare `Bearer <token>`, and `Basic <base64>`.
    { re: /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, fn: () => `Bearer ${MASK}` },
    { re: /\bBasic\s+[A-Za-z0-9+/]{6,}={0,2}/g, fn: () => `Basic ${MASK}` },

    // Labelled secrets, quoted JSON keys included: `"apiKey": "..."`.
    {
        re: new RegExp(String.raw`(["']?)(${SECRET_LABEL})\1(\s*[=:]\s*)(${VALUE})`, 'gi'),
        fn: (_m, q, label, eq, value: string) => `${q}${label}${q}${eq}${quoteLike(value, MASK)}`,
    },
    {
        re: new RegExp(String.raw`(["']?)(${KEY_LABEL})\1(\s*[=:]\s*)(${VALUE})`, 'gi'),
        fn: (m, q, label, eq, value: string) => (value.replace(/^["']|["']$/g, '').length >= 8 ? `${q}${label}${q}${eq}${quoteLike(value, MASK)}` : m),
    },

    // JSON Web Tokens.
    { re: /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]+)?/g, fn: () => MASK },

    // Provider-style API keys (OpenAI `sk-…`, Anthropic `sk-ant-…`), Stripe-style
    // `sk_live_…`, `rk_test_…`, `pk_live_…`.
    { re: /\bsk-[A-Za-z0-9_-]{6,}/g, fn: () => MASK },
    { re: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}/g, fn: () => MASK },

    // Well-known token formats, scrubbed even when BARE (no `token=` label):
    //   GitHub PATs (ghp_/gho_/ghu_/ghs_/ghr_ + the fine-grained `github_pat_`),
    //   AWS access-key ids (AKIA…), Google API keys (AIza…), Slack tokens (xox…).
    { re: /\bgh[oprsu]_[A-Za-z0-9]{20,}\b/g, fn: () => MASK },
    { re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, fn: () => MASK },
    { re: /\bAKIA[0-9A-Z]{16}\b/g, fn: () => MASK },
    { re: /\bAIza[A-Za-z0-9_-]{35}\b/g, fn: () => MASK },
    { re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, fn: () => MASK },

    // A long hex run (32 or more) is masked unless it says it is a hash: a git
    // commit id (exactly 40), or labelled `sha1`, `sha256`, `blob:`, `hash`,
    // `digest`, `commit` or `build` just before it.
    {
        re: /(\b(?:sha1|sha256|blob|hash|digest|commit|build)\b[\s:=]*)?\b([0-9a-f]{32,})\b/gi,
        fn: (m, label: string | undefined, hex: string) => (label || hex.length === 40 || !/[0-9]/.test(hex) || !/[a-f]/i.test(hex) ? m : MASK),
    },

    // A long base64 or base64url run (32 or more) mixing upper case, lower
    // case and digits: a key, not a word. One with `/` in it is taken only when
    // it ends in `=` padding, so a long path stays.
    {
        re: /(?<![\w+/=-])[A-Za-z0-9+/_-]{32,}={0,2}(?![\w+/=-])/g,
        fn: (m) => (/[a-z]/.test(m) && /[A-Z]/.test(m) && /[0-9]/.test(m) && (!m.includes('/') || m.endsWith('=')) ? MASK : m),
    },

    // IPv4 addresses (LAN peer ids) — keep loopback / unspecified, which are not
    // identifying and are useful diagnostics.
    {
        re: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
        fn: (m) => (m === '127.0.0.1' || m === '0.0.0.0' ? m : MASK),
    },
    // IPv6 addresses in their `::` short form (`fe80::1`, `2001:db8::1`), and the
    // full eight-group form; loopback `::1` stays.
    {
        re: /(?<![\w:])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?)(?![\w:])/gi,
        fn: (m) => (m === '::1' || m === '::' ? m : MASK),
    },
];

/**
 * Scrub a single string of secrets, home-dir prefixes, and LAN addresses. Safe to
 * call on any user-facing or logged text before it leaves the app.
 */
export function redactText(input: string, options: RedactOptions = {}): string {
    let out = homes(input, options.home ?? 'mask');
    for (const rule of RULES) out = out.replace(rule.re, rule.fn);
    return out;
}

/**
 * Recursively redact a JSON-ish value (string / array / object), returning a new
 * value with every string scrubbed via {@link redactText}, and the value of a
 * field whose key name says it is a secret ({@link isSecretKey}) masked
 * whatever it is, a whole object or list included. Non-string scalars are otherwise returned unchanged. Used to
 * sanitize a {@link import('../store/logStore').LogFields} blob before it is
 * serialized into a report.
 */
export function redactValue(value: unknown, options: RedactOptions = {}): unknown {
    if (typeof value === 'string') return redactText(value, options);
    if (Array.isArray(value)) return value.map((v) => redactValue(v, options));
    if (value && typeof value === 'object') {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value)) out[k] = isSecretKey(k) && v !== null && v !== undefined ? MASK : redactValue(v, options);
        return out;
    }
    return value;
}
