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
 * often takes (labelled key/token/secret assignments, `Authorization` headers,
 * provider keys, private keys, webhook links), home-dir path prefixes, e-mail
 * addresses, machine names, and IP addresses (LAN peers).
 *
 * Home folders are matched in every shape a path takes in a log: any case,
 * spaces and apostrophes in the user's folder, escaped (`\\`) and URL-encoded
 * separators and names, `Documents and Settings`, `file:///`, network shares,
 * WSL's `/mnt/c`, macOS volumes, `/var/home`, `~user`. A user folder at the
 * end of a path runs to the end of the line or the next punctuation, since a
 * name can have spaces. When the app knows the real home folder
 * ({@link setKnownHome}) it and the user's name go too: see {@link maskName}
 * for the rule on the name.
 *
 * Every pattern starts only at the start of a word or a path and is bounded,
 * and each line is cut at {@link LINE_CAP} characters before cleaning, so one
 * long hostile line costs linear time.
 *
 * Redaction is intentionally conservative-to-over-redact: a false positive
 * (scrubbing something harmless) is acceptable; a false negative (leaking a
 * secret into a public GitHub issue) is not.
 */

/** The single placeholder every redaction collapses to, so the output is obvious. */
const MASK = '«redacted»';

/** The longest line cleaned; the rest of a longer line is left out, cut at a space. */
export const LINE_CAP = 4000;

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
    /**
     * Words the text itself uses (labels, part names, kind ids, units): the
     * user's name is left as a free word when it is one of these, never in a
     * path or a machine name. Added to {@link COMMON_WORDS}.
     */
    words?: ReadonlySet<string>;
}

/**
 * Words common in logs and reports. The user's name or a patch's name is
 * not masked as a free word when it is one of these (a user `max` keeps
 * "max latency"); it is always masked in a path or a machine name.
 */
export const COMMON_WORDS: ReadonlySet<string> = new Set(
    (
        'a an the and or but of to in on at by for from with as is are was be been it its this that these those not no yes ' +
        'all any one two my me we us our you your he she they them so do does did go up down if then else when what who ' +
        'out off over under into onto per via new old open close closed get set put run ran add max min avg mean sum count ' +
        'audio sound input inputs output outputs device devices card buffer buffers latency rate rates sample samples ' +
        'frame frames period ahead channel channels hz khz ms sec s us ns db gb mb kb bit bits mono stereo left right ' +
        'midi note notes engine core host hosts plugin plugins kind kinds patch patches node nodes wire wires port ports ' +
        'mixer gain level volume master main default test tests user users home root music file files folder path name ' +
        'error errors warn warning info debug trace log logs live idle dead ok fail failed failure ready running stopped ' +
        'missing held late lost dropped started start stop play playing record recording track tracks clip clips loop ' +
        'looper song project library app system settings setting mode keyboard low high fast slow safe auto manual usb ' +
        'version build update channel stable canary dev release desktop browser page web view panel window session ' +
        'protocol status state health reason time timer clock tempo bpm beat bar bars key scale chord pitch osc sine ' +
        'saw square noise filter delay reverb verb synth drum drums bass meter scope'
    ).split(' '),
);

// A path separator as logs write it: `/`, one to four `\` (escaped in JSON or
// Rust's Debug), or URL-encoded.
const SEP = String.raw`(?:\\{1,4}|/|%2[fF]|%5[cC])`;
// One character of a user folder: anything but a separator, or a
// URL-encoded character that is not one.
const SEG_CHAR = String.raw`(?:[^\\/\r\n"<>|*?%]|%(?!2[fF]|5[cC])[0-9a-fA-F]{2})`;
// At the end of a path, the folder runs to the line's end or the next
// punctuation: a name can have spaces.
const END_CHAR = String.raw`(?:[^\\/\r\n\t"'<>|*?,;:()[\]{}=%]|'(?=[A-Za-z])|%(?!2[fF]|5[cC])[0-9a-fA-F]{2})`;
const SEG = String.raw`(?:${SEG_CHAR}{1,64}?(?=${SEP})|${END_CHAR}{1,64})`;
// `C:\Users\`, `c:/users/`, `C%3A%5CUsers%5C`, `C:\Documents and Settings\`.
const WIN_HOME = String.raw`[a-z](?::|%3[aA])${SEP}(?:users|documents and settings)${SEP}`;
// `/home/`, `/Users/` at the start of a path (not `/srv/users/`), and the
// roots a home sits under elsewhere: `/var/home/`, WSL's `/mnt/c/Users/`, a
// macOS volume's `/Volumes/X/Users/`, a share's `\\server\Users\`.
const UNIX_HOME = String.raw`(?<![\w.~-])(?:/var|/mnt/[a-z]|/volumes/[^/\r\n]{1,64}?|(?:\\\\|//)[^\\/\s:]{1,64}?)?${SEP}(?:users|home)${SEP}`;
const HOME_RE = new RegExp(String.raw`(${WIN_HOME}|${UNIX_HOME})(${SEG})`, 'gi');
const TILDE_USER_RE = /(?<![\w~\\/.-])~[a-z][\w.-]{0,31}(?=[\\/])/gi;
const ROOT_RE = /(?<![\w.~-])\/root(?=\/|\s|$|["')\]])/g;

function escapeRe(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/**
 * A pattern for `text` as a log may write it: each character as itself or
 * URL-encoded. With `loose`, spaces and the joiners `_ + . ' ’ -` match one
 * another or nothing (`John Smith`, `John_Smith`, `John%20Smith`,
 * `JohnSmith`); otherwise a space matches ` `, `%20` or `+`.
 */
export function textPattern(text: string, loose = false): string {
    let out = '';
    for (const ch of text) {
        if (/[A-Za-z0-9]/.test(ch)) out += ch;
        else if (loose && /[\s_+.'’-]/.test(ch)) out += String.raw`(?:[\s_+.'’-]|%[0-9a-fA-F]{2})?`;
        else if (/\s/.test(ch)) out += '(?: |%20|\\+)';
        else {
            const encoded = encodeURIComponent(ch);
            out += encoded === ch ? escapeRe(ch) : `(?:${escapeRe(ch)}|${encoded})`;
        }
    }
    return out;
}

/** A domain a machine is named under on a home network. */
const HOST_SUFFIX = /(?:\.(?:local|lan|home|box|localdomain|arpa)|-(?:pc|laptop|desktop|imac|mbp|macbook(?:-pro|-air)?|mac-mini))$/i;

/**
 * Mask a name (the user's, or a patch's) in `text`, by this rule:
 *  - in a path (a separator before or after it) and in a file name
 *    (`<name>.<ext>`, `<name>_backup.oj`): always;
 *  - in a machine name (`max-PC`, `maxs-imac.local`, a dotted or dashed word
 *    holding it apart): always, the whole word;
 *  - as a free word, bounded by anything but a letter or digit: when it has
 *    at least two characters and is not a word the text itself uses
 *    ({@link COMMON_WORDS} and `words`);
 *  - glued to other letters (`Samson` for `Sam`): never, that is another word.
 * `whole` says whether a machine-name match takes the whole word (the user)
 * or only the name (a patch, whose `_backup.oj` stays).
 */
export function maskName(text: string, name: string, replacement: string, words: ReadonlySet<string>, whole: boolean): string {
    // A name of only joiners would match nothing at all, everywhere.
    if (!/[\p{L}\p{N}]/u.test(name)) return text;
    const re = new RegExp(String.raw`(?<![\p{L}\p{N}_.-])([\p{L}\p{N}_.-]{0,64}?)(${textPattern(name, true)})([\p{L}\p{N}_.-]{0,64})(?![\p{L}\p{N}_.-])`, 'giu');
    return text.replace(re, (match: string, pre: string, found: string, post: string, offset: number, all: string) => {
        const glued = (pre !== '' && LETTER_OR_DIGIT.test(pre.slice(-1))) || (post !== '' && LETTER_OR_DIGIT.test(post[0]!));
        const fileLike = /\.[A-Za-z0-9]{1,8}$/.test(post);
        const hosty = /[.-]/.test(pre + post) && !fileLike;
        if (hosty && HOST_SUFFIX.test(match)) return whole ? replacement : `${pre}${replacement}${post}`;
        if (glued) return match;
        if (hosty) return words.has(match.toLowerCase()) ? match : whole ? replacement : `${pre}${replacement}${post}`;
        const before = all.slice(Math.max(0, offset - 3), offset);
        const after = all.slice(offset + match.length, offset + match.length + 3);
        const inPath = /(?:[\\/]|%2[fF]|%5[cC])$/.test(before) || /^(?:[\\/]|%2[fF]|%5[cC])/.test(after);
        if (inPath || fileLike) return `${pre}${replacement}${post}`;
        const word = found.toLowerCase();
        if ([...found].length < 2 || words.has(word) || COMMON_WORDS.has(word)) return match;
        return `${pre}${replacement}${post}`;
    });
}

let knownHome: { home: RegExp; names: string[] } | null = null;

/**
 * Tell the redactor the real home folder (from the desktop app), so it and
 * the user's name are taken out wherever they appear, in any shape: the
 * folder in every encoding, the name by the rule of {@link maskName}. A
 * one-letter name is taken out of paths only.
 */
export function setKnownHome(home: string | null): void {
    const trimmed = home?.replace(/[\\/]+$/, '') ?? '';
    if (!trimmed) {
        knownHome = null;
        return;
    }
    const parts = trimmed.split(/[\\/]+/);
    const user = parts[parts.length - 1] ?? '';
    const pattern = parts.map((p) => textPattern(p)).join(SEP);
    const names = [user, ...user.split(/[\s_+.'’-]+/).filter((p) => p !== user)].filter((n) => /[\p{L}\p{N}]/u.test(n));
    knownHome = { home: new RegExp(`${pattern}(?![\\p{L}\\p{N}])`, 'giu'), names };
}

/** Whether the real home folder is known ({@link setKnownHome}). */
export function hasKnownHome(): boolean {
    return knownHome !== null;
}

function homes(text: string, how: 'mask' | 'tilde', words: ReadonlySet<string>): string {
    let out = text;
    if (knownHome) out = out.replace(knownHome.home, how === 'tilde' ? '~' : MASK);
    out = out.replace(HOME_RE, (_m, prefix: string, seg: string) => {
        const trailing = /\s*$/.exec(seg)![0];
        return (how === 'tilde' ? '~' : prefix + MASK) + trailing;
    });
    out = out.replace(TILDE_USER_RE, how === 'tilde' ? '~' : `~${MASK}`);
    if (how === 'tilde') out = out.replace(ROOT_RE, '~');
    if (knownHome) {
        for (const name of knownHome.names) {
            if ([...name].length === 1) {
                out = out.replace(new RegExp(String.raw`(?<=[\\/])${textPattern(name)}(?=[\\/])`, 'giu'), MASK);
            } else {
                out = maskName(out, name, MASK, words, true);
            }
        }
    }
    return out;
}

// Label words whose value is a secret: `api_key=`, `GITHUB_TOKEN=`,
// `"apiKey":`, `?access_token=`, `client_secret:`, `MY_PASSWORD=`, the
// engine's door `word=`, `"secrets":`, and the short `pass=`, `pw=`,
// `creds=`, `bearer=`. A label starts at the start of a word (so the search
// is linear), and may be longer before the secret word (`aws_secret_access_key`).
const LONG_LABEL = String.raw`(?:(?:(?:api|access|private|provider)[_-]?key|secret|password|credential)s?|token|passwd|pwd|passphrase|cookie|session[_-]?id|signature|auth(?:[_-]?token)?|word)`;
const SHORT_LABEL = String.raw`(?:[A-Za-z0-9]{1,32}[_-])?(?:pass|pw|creds|bearer)`;
const SECRET_LABEL = String.raw`(?<![A-Za-z0-9_-])(?:[A-Za-z0-9_-]{0,64}?${LONG_LABEL}|${SHORT_LABEL})`;
// A generic `key` label (`?key=`, `"key":`) only masks a value of eight or more
// characters, so a musical `key=C` stays.
const KEY_LABEL = String.raw`(?<![A-Za-z0-9_-])(?:[A-Za-z0-9_-]{0,64}?[_-])?key`;
// A value: quoted, a list, a call (`Some(...)`), or a bare word.
const QUOTED = String.raw`"(?:[^"\\\r\n]|\\.){0,1024}"|'[^'\r\n]{0,1024}'`;
// A quoted, listed or called value too long for the bounded forms: the rest
// of the line goes, so no part of it is left.
const REST = String.raw`(?:Some)?["'[(][^\r\n]*`;
const VALUE = String.raw`(?:${QUOTED}|\[[^\]\r\n]{0,1024}\]|(?:Some)?\([^)\r\n]{0,1024}\)|${REST}|[^\s"'<>,;&}\]]+)`;
const ASSIGN = String.raw`\s*(?:=>|[=:])\s*`;

/** The mask, in the same quotes the value had, so JSON stays JSON. */
function quoteLike(value: string, mask: string): string {
    const q = value[0] === '"' || value[0] === "'" ? value[0] : '';
    return `${q}${mask}${q}`;
}

/** Whether a field's key name says its value is a secret. */
export function isSecretKey(name: string): boolean {
    return /(?:(?:api|access|private|provider|secret)[_-]?keys?|secret|token|passw(?:or)?d|pwd|passphrase|credential|cookie|session[_-]?id|signature|^auth|authorization|bearer|^creds?$|^pass$|^pw$|^key$|^word$)/i.test(name);
}

// Private keys in PEM, from BEGIN to END whole (or to the end of the text).
const PEM_RE = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----[\s\S]{0,20000}?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----|$)/g;

// Ordered (pattern, replacer) rules. Applied in sequence; earlier, more specific
// rules run before broader ones.
const RULES: readonly { re: RegExp; fn: Replacer }[] = [
    // The verified provider-key env vars: `NAME=value`, `NAME: value`, `NAME value`.
    {
        re: new RegExp(String.raw`\b(${SECRET_ENV_VARS.join('|')})(?:\s*[=:]\s*|\s+)(?:${QUOTED}|${REST}|[^\s"']+)`, 'gi'),
        fn: (_m, p1) => `${p1}=${MASK}`,
    },

    // `Authorization: <anything>`, whatever the scheme: the rest of the line,
    // or the quoted value.
    {
        re: new RegExp(String.raw`(?<![\w-])(["']?)((?:proxy-)?authori[sz]ation)\1(${ASSIGN})(${QUOTED}|[^\r\n]+)`, 'gi'),
        fn: (_m, q, label, eq, value: string) => `${q}${label}${q}${eq}${quoteLike(value, MASK)}`,
    },
    // A secret in a pair: `("ANTHROPIC_API_KEY", "abc")`, `("Authorization", "Token x")`.
    {
        re: new RegExp(String.raw`(["'])((?:proxy-)?authori[sz]ation|${SECRET_LABEL}|[A-Z0-9_]{0,64}KEY)\1(\s*,\s*)(${QUOTED}|${REST})`, 'gi'),
        fn: (_m, q, label, comma, value: string) => `${q}${label}${q}${comma}${quoteLike(value, MASK)}`,
    },

    // `scheme://user:pass@host`, `scheme://:pass@host`, `scheme://user@host`.
    { re: /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/@]{1,256}@/gi, fn: (_m, p1) => `${p1}${MASK}@` },

    // Webhook links: Slack's, Discord's and any `/webhooks/` path.
    { re: /(hooks\.slack\.com)\/[^\s"'<>]+/gi, fn: (_m, host) => `${host}/${MASK}` },
    { re: /(\/webhooks?)\/[^\s"'<>]+/gi, fn: (_m, path) => `${path}/${MASK}` },

    // Bare `Bearer <token>` and `Basic <base64>`.
    { re: /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, fn: () => `Bearer ${MASK}` },
    { re: /\bBasic\s+[A-Za-z0-9+/]{6,}={0,2}/g, fn: () => `Basic ${MASK}` },

    // Labelled secrets, quoted JSON keys included: `"apiKey": "..."`,
    // `password => "x"`, `token: ["a", "b"]`, `api_key: Some("x")`.
    {
        re: new RegExp(String.raw`(["']?)(${SECRET_LABEL})\1(${ASSIGN})(${VALUE})`, 'gi'),
        fn: (_m, q, label, eq, value: string) => `${q}${label}${q}${eq}${quoteLike(value, MASK)}`,
    },
    {
        re: new RegExp(String.raw`(["']?)(${KEY_LABEL})\1(${ASSIGN})(${VALUE})`, 'gi'),
        fn: (m, q, label, eq, value: string) => (value.replace(/^["'[(]|["')\]]$/g, '').length >= 8 ? `${q}${label}${q}${eq}${quoteLike(value, MASK)}` : m),
    },
    // A Rust struct named like a secret: `ApiKey { value: "x" }`.
    {
        re: new RegExp(String.raw`(${SECRET_LABEL}|${KEY_LABEL})(\s*)\{[^}\r\n]{0,512}\}`, 'gi'),
        fn: (_m, label, space) => `${label}${space}{ ${MASK} }`,
    },
    // `password hunter2`: a password word followed by its value.
    {
        re: /(?<![A-Za-z0-9_-])(password|passwd|passphrase)((?:\s+(?:is|was))?\s+)(?![«=:>])([^\s"'<>,;&]+)/gi,
        fn: (_m, label, space) => `${label}${space}${MASK}`,
    },

    // JSON Web Tokens.
    { re: /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]+)?/g, fn: () => MASK },

    // Provider-style API keys (OpenAI `sk-…`, Anthropic `sk-ant-…`), Stripe-style
    // `sk_live_…`, `rk_test_…`, `pk_live_…`.
    { re: /\bsk-[A-Za-z0-9_-]{6,}/g, fn: () => MASK },
    { re: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}/g, fn: () => MASK },

    // Well-known token formats, scrubbed even when BARE (no `token=` label):
    //   GitHub PATs (ghp_/gho_/ghu_/ghs_/ghr_ + the fine-grained `github_pat_`),
    //   GitLab (glpat-), npm (npm_), Hugging Face (hf_), AWS access-key ids
    //   (AKIA…), Google API keys (AIza…), Slack tokens (xox…).
    { re: /\bgh[oprsu]_[A-Za-z0-9]{20,}\b/g, fn: () => MASK },
    { re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, fn: () => MASK },
    { re: /\bglpat-[A-Za-z0-9_-]{20,}/g, fn: () => MASK },
    { re: /\bnpm_[A-Za-z0-9]{20,}\b/g, fn: () => MASK },
    { re: /\bhf_[A-Za-z0-9]{20,}\b/g, fn: () => MASK },
    { re: /\bAKIA[0-9A-Z]{16}\b/g, fn: () => MASK },
    { re: /\bAIza[A-Za-z0-9_-]{35}\b/g, fn: () => MASK },
    { re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, fn: () => MASK },

    // A long hex run (32 or more) is masked unless it says it is a hash: a git
    // commit id (exactly 40), or labelled `sha1`, `sha256`, `blob:`, `hash`,
    // `digest`, `commit` or `build` just before it.
    {
        re: /(\b(?:sha1|sha256|blob|hash|digest|commit|build)\b[\s:=]{0,4})?\b([0-9a-f]{32,})\b/gi,
        fn: (m, label: string | undefined, hex: string) => (label || hex.length === 40 || !/[0-9]/.test(hex) || !/[a-f]/i.test(hex) ? m : MASK),
    },

    // A long base64 or base64url run (32 or more) mixing upper case, lower
    // case and digits: a key, not a word. One with `/` in it is taken only when
    // it ends in `=` padding, so a long path stays.
    {
        re: /(?<![\w+/=-])[A-Za-z0-9+/_-]{32,}={0,2}(?![\w+/=-])/g,
        fn: (m) => (/[a-z]/.test(m) && /[A-Z]/.test(m) && /[0-9]/.test(m) && (!m.includes('/') || m.endsWith('=')) ? MASK : m),
    },

    // E-mail addresses, and machine names on a home network (`alice-laptop.local`, `ALICE-PC`).
    { re: /(?<![\w.+-])[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}/g, fn: () => MASK },
    { re: /(?<![\w.-])[\w-]{1,63}(?:\.[\w-]{1,63}){0,4}\.(?:local|lan|localdomain|home\.arpa|fritz\.box)(?![\w.-])/gi, fn: () => MASK },
    { re: /(?<![\w.-])[\w-]{1,63}-PC(?![\w.-])/gi, fn: () => MASK },

    // IPv4 addresses (LAN peer ids) — keep loopback / unspecified, which are not
    // identifying and are useful diagnostics.
    {
        re: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
        fn: (m) => (m === '127.0.0.1' || m === '0.0.0.0' ? m : MASK),
    },
    // IPv6 addresses in their `::` short form (`fe80::1`, `2001:db8::1`), and the
    // full eight-group form; loopback `::1` stays. A short form is taken only
    // with a digit and either three groups or a four-digit group holding a
    // digit, so `dead::beef`, `a::b` and `ratio 1::2` stay.
    {
        re: /(?<![\w:])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?)(?![\w:])/gi,
        fn: (m) => {
            if (m === '::1' || m === '::') return m;
            const groups = m.split(':').filter(Boolean);
            const full = !m.includes('::');
            const likely = /[0-9]/.test(m) && (groups.length >= 3 || groups.some((g) => g.length === 4 && /[0-9]/.test(g)));
            return full || likely ? MASK : m;
        },
    },
];

/** Cut a line longer than {@link LINE_CAP} at its last space before the cap; an unbroken run goes whole. */
function capLine(line: string): string {
    const cut = line.slice(0, LINE_CAP);
    const space = Math.max(cut.lastIndexOf(' '), cut.lastIndexOf('\t'));
    const kept = space > 0 ? cut.slice(0, space) : '';
    return `${kept}${kept ? ' ' : ''}… (${line.length - kept.length} characters left out)`;
}

/**
 * Mask secrets alone: private keys, labelled values, tokens, addresses. Run
 * before anything else rewrites a line (a patch or user named like a label
 * must not hide that label); {@link redactText} runs it too.
 */
export function redactSecrets(text: string): string {
    let out = text.replace(PEM_RE, MASK);
    for (const rule of RULES) out = out.replace(rule.re, rule.fn);
    return out;
}

/** Cut every line longer than {@link LINE_CAP} ({@link redactText} does this first). */
export function capLines(text: string): string {
    return text.replace(CAP_RE, capLine);
}

const CAP_RE = new RegExp(`[^\\r\\n]{${LINE_CAP + 1},}`, 'g');

/**
 * Scrub a single string of secrets, home-dir prefixes, names and LAN
 * addresses. Safe to call on any user-facing or logged text before it leaves
 * the app. Lines longer than {@link LINE_CAP} are cut first.
 */
export function redactText(input: string, options: RedactOptions = {}): string {
    const words = options.words ?? COMMON_WORDS;
    let out = capLines(input);
    // Secrets first, while every label is still there (a user named like a
    // label must not hide one), then homes and names, then the rules again
    // for anything a path held.
    out = redactSecrets(out);
    out = homes(out, options.home ?? 'mask', words);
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
