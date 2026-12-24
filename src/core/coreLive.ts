/**
 * The live side of a served patch, as lines: its sound card (`audio`), notes
 * played into it (`note`, `played`, `time`, `notes`) and the stored bytes it
 * names (`blob:` constants, `missing`, `fetch`, `blob`).
 *
 * Plain functions over text, so the session, the stores and the tests share
 * one reading of each line.
 */

import { fromBase64, toBase64 } from './base64';
import { unquoteText, words, type CoreDoc } from './protocol';

/** What `audio` says of the device a patch plays on. */
export interface CoreAudio {
    device: string;
    rate: number;
    channels: number;
    /** Frames the device asks for at a time. */
    period: number;
    /** Frames the engine runs ahead of the card. */
    ahead: number;
    latencyMs: number;
    /**
     * The latency asked for, in ms: `latencyMs` can be longer when the card's
     * period is. `null` from an engine that does not say.
     */
    askedMs: number | null;
    played: number;
    underruns: number;
    /** Frames of silence the card was given because the engine was late. */
    silent: number;
    longest: number;
    /** The longest one request held the engine, in ms. */
    heldMs: number;
    /** Whether the card is given silence while the patch runs on. */
    muted: boolean;
    /** How loud the patch is on the card, from 0 to 1 as a slider shows it. Absent from an engine that does not say. */
    level?: number;
    /** Whether the engine plays the card itself, with nothing in between: such a card can run at a few turns of sound. */
    direct: boolean;
    /**
     * Whether the patch is in use: sound reached the card in the last two
     * seconds. `null` from an engine that does not say.
     */
    sounding: boolean | null;
    /** Takes being recorded, and transports playing or counting in. */
    recording: number;
    rolling: number;
    /** How often the card went away. Absent while it never did, or from an engine that does not say. */
    losses?: CardLosses;
    /** The card somebody switched away from while it was gone, once it is there again. Going back is theirs to choose. */
    back?: string;
    /** The computer's own job that was at work at the last gap. Absent when there was none, or from an engine that does not say. */
    job?: GapJob;
}

/** A job the computer starts by a timer, at work while the card was given silence. */
export interface GapJob {
    /** Its name, as people know it: `snapper-cleanup`. */
    name: string;
    /** At how many gaps in a row it was at work. */
    gaps: number;
    /** When the last of them was, in ms since 1970. */
    at: number;
}

/** A card that lost its connection while the patch played on it: how often, and the last time. */
export interface CardLosses {
    count: number;
    /** Whether it is away now. */
    away: boolean;
    /** How long it was away in all, and the last time, in ms. */
    awayMs: number;
    lastMs: number;
    /** When it last went, in ms since 1970, and its name. */
    at: number;
    card: string;
}

function settings(rest: string): Map<string, string> {
    const found = new Map<string, string>();
    // `device="USB Audio"` may hold spaces: take quoted values whole.
    for (const match of rest.matchAll(/(\w+)=("(?:[^"\\]|\\.)*"|\S+)/g)) {
        const raw = match[2]!;
        found.set(match[1]!, unquoteDevice(raw));
    }
    return found;
}

/**
 * Read the rest of an `audio ...` answer line. `null` for `audio off` (served
 * without a device) and for anything that is not a device line.
 */
export function parseAudioLine(rest: string): CoreAudio | null {
    if (!rest.includes('=')) return null;
    const s = settings(rest);
    const number = (key: string) => {
        const value = Number(s.get(key));
        return Number.isFinite(value) ? value : 0;
    };
    if (!s.has('device') || !s.has('rate')) return null;
    return {
        device: s.get('device')!,
        rate: number('rate'),
        channels: number('channels'),
        period: number('period'),
        ahead: number('ahead'),
        latencyMs: number('latency_ms'),
        askedMs: s.has('asked_ms') && Number.isFinite(Number(s.get('asked_ms'))) ? Number(s.get('asked_ms')) : null,
        played: number('played'),
        underruns: number('underruns'),
        silent: number('silent'),
        longest: number('longest'),
        heldMs: number('held_ms'),
        // An engine from before muting has no such field, and always plays.
        muted: s.get('muted') === 'yes',
        ...(s.has('level') ? { level: number('level') } : {}),
        direct: s.get('direct') === 'yes',
        sounding: s.has('sounding') ? s.get('sounding') === 'yes' : null,
        recording: number('recording'),
        rolling: number('rolling'),
        ...(number('losses') > 0
            ? { losses: { count: number('losses'), away: s.get('away') === 'yes', awayMs: number('away_ms'), lastMs: number('last_ms'), at: number('lost_at'), card: s.get('lost') ?? s.get('device')! } }
            : {}),
        ...(s.has('back') ? { back: s.get('back')! } : {}),
        ...(s.has('job') ? { job: { name: s.get('job')!.replace(/\.timer$/, ''), gaps: number('job_gaps'), at: number('job_at') } } : {}),
    };
}

/** What the computer's own choice of a card is called: PipeWire or another sound server, not a card with a cable. */
const SYSTEM_DEFAULT = 'System Default';

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

/** A card that went away, in words: a few for the top bar, a title and a sentence for the toast. */
export function describeLosses(losses: CardLosses): { short: string; title: string; detail: string } {
    const { count, away, lastMs, at, card } = losses;
    const system = card === SYSTEM_DEFAULT;
    const name = system ? 'Sound output' : card;
    const times = count === 1 ? '' : ` ${count} times`;
    const when = count === 1 ? `At ${clock(at)}.` : `${count} times so far, last at ${clock(at)}.`;
    return {
        short: away ? `${name} is gone` : system ? `${name} stopped${times}` : `${name} was gone${times}`,
        title: away ? `${name} is gone` : system ? `${name} stopped for ${seconds(lastMs)}` : `${name} lost its connection for ${seconds(lastMs)}`,
        detail: `${when} ${away ? 'It plays again as soon as it is back.' : system ? 'It came back by itself.' : 'Check its cable.'}`,
    };
}

/** What was at work at the last gap, in one sentence. */
export const describeJob = (job: GapJob): string =>
    `The last ${job.gaps > 1 ? `${job.gaps} gaps` : 'gap'} came while ${job.name} ran on this computer (${clock(job.at)}).`;

/** What `audio` says of the sound input the patch's `audio.in` nodes hear (its `input ...` line). */
export interface CoreInput {
    device: string;
    rate: number;
    channels: number;
    latencyMs: number;
    /** Frames taken from the input so far. */
    taken: number;
    /** Frames left out because the engine was held up. */
    dropped: number;
}

/** Read the rest of an `input ...` line of the answer to `audio`. */
export function parseInputLine(rest: string): CoreInput | null {
    const s = settings(rest);
    if (!s.has('device')) return null;
    const number = (key: string) => {
        const value = Number(s.get(key));
        return Number.isFinite(value) ? value : 0;
    };
    return {
        device: s.get('device')!,
        rate: number('rate'),
        channels: number('channels'),
        latencyMs: number('latency_ms'),
        taken: number('taken'),
        dropped: number('dropped'),
    };
}

/** Where a routed `audio.out` node's own device is (`state=` of its `route` line). */
export type RouteState = 'playing' | 'opening' | 'away' | 'main' | 'off';

/** What `audio` says of an `audio.out` node routed to a device of its own (its `route ...` line). */
export interface CoreRoute {
    node: string;
    /** The device as the engine listed it. */
    device: string;
    state: RouteState;
    /** The level its ring is kept at, in ms: how much later than the patch it is heard. 0 when it does not play. */
    latencyMs: number;
    /** How much faster its clock runs than the main device's, in parts in a million. */
    driftPpm: number;
    underruns: number;
}

const ROUTE_STATES: readonly RouteState[] = ['playing', 'opening', 'away', 'main', 'off'];

/** Read the rest of a `route <node> device="..." state=...` line of the answer to `audio`. */
export function parseRouteLine(rest: string): CoreRoute | null {
    const node = /^(\S+)\s/.exec(rest)?.[1];
    if (!node) return null;
    const s = settings(rest.slice(node.length));
    const state = s.get('state') as RouteState | undefined;
    if (!s.has('device') || !state || !ROUTE_STATES.includes(state)) return null;
    const number = (key: string) => {
        const value = Number(s.get(key));
        return Number.isFinite(value) ? value : 0;
    };
    return { node, device: s.get('device')!, state, latencyMs: number('latency_ms'), driftPpm: number('drift_ppm'), underruns: number('underruns') };
}

/** The `route` lines of an answer to `audio`, by node. */
export function routesOf(lines: readonly { head: string; rest: string }[]): Record<string, CoreRoute> {
    const routes: Record<string, CoreRoute> = {};
    for (const line of lines) {
        const route = line.head === 'route' ? parseRouteLine(line.rest) : null;
        if (route) routes[route.node] = route;
    }
    return routes;
}

/** A sound device as `devices` lists it: an output a patch can play on, or an input it can hear. */
export interface CoreDevice {
    name: string;
    /** The computer's default. */
    isDefault: boolean;
    /** The one the patch plays on, or hears, now. */
    current: boolean;
    channels: number;
    /** Its own rate. */
    rate: number;
    /** The usual rates it can be opened at, and its own. */
    rates: number[];
}

/** Read the rest of an `output "<name>" default=... current=... channels=... rate=... rates=...` (or `input ...`) line. */
export function parseDeviceLine(rest: string): CoreDevice | null {
    const quoted = /^"((?:[^"\\]|\\.)*)"(.*)$/.exec(rest);
    if (!quoted) return null;
    const s = settings(quoted[2]!);
    return {
        name: unescapeDevice(quoted[1]!),
        isDefault: s.get('default') === 'yes',
        current: s.get('current') === 'yes',
        channels: Number(s.get('channels')) || 0,
        rate: Number(s.get('rate')) || 0,
        rates: (s.get('rates') ?? '').split(',').map(Number).filter((r) => Number.isFinite(r) && r > 0),
    };
}

const ESCAPED: Record<string, string> = { t: '\t', n: '\n', r: '\r', '0': '\0' };
const ESCAPES: Record<string, string> = { '\t': 't', '\n': 'n', '\r': 'r', '\0': '0' };

/** A name as the engine writes it in quotes (Rust's `{:?}`), read back: `\t`, `\n`, `\r`, `\0`, `\u{..}` and an escaped character. */
function unescapeDevice(inside: string): string {
    return inside.replace(/\\(?:u\{([0-9a-fA-F]{1,6})\}|(.))/g, (whole, hex: string | undefined, char: string | undefined) => {
        if (hex !== undefined) {
            const code = parseInt(hex, 16);
            return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
        }
        return ESCAPED[char!] ?? char!;
    });
}

/** A device name read back from what {@link quoteDevice} wrote; one without quotes is itself. */
export const unquoteDevice = (said: string): string => (/^".*"$/.test(said) ? unescapeDevice(said.slice(1, -1)) : said);

/**
 * A device name as `audio device` and `audio input` take it: in quotes, so
 * spaces and quotes survive, and with the escapes the engine reads back, so a
 * name with a tab or another control character in it reaches it whole.
 */
export function quoteDevice(name: string): string {
    let escaped = '';
    for (const char of name) {
        const code = char.codePointAt(0)!;
        if (char === '\\' || char === '"') escaped += `\\${char}`;
        else if (ESCAPES[char]) escaped += `\\${ESCAPES[char]}`;
        else if (code < 0x20 || code === 0x7f) escaped += `\\u{${code.toString(16)}}`;
        else escaped += char;
    }
    return `"${escaped}"`;
}

/** What `plugins` says of one node of a plugin kind. */
export interface CorePlugin {
    node: string;
    kind: string;
    /** `held`: held back in Safe Mode, no host started. */
    state: 'starting' | 'running' | 'stopped' | 'missing' | 'held';
    /** Frames its sound comes out late. */
    latency: number;
    /** Blocks it gave back too late, let through or silent. */
    late: number;
    editor: boolean;
    confined: boolean;
    /** The plugin's name, or why it stopped. */
    said: string;
}

/** Read the rest of a `plugin <node> <kind> <state> key=value ... "<name or why>"` line. */
export function parsePluginLine(rest: string): CorePlugin | null {
    const match = /^(\S+) (\S+) (starting|running|stopped|missing|held)\b(.*)$/.exec(rest);
    if (!match) return null;
    const tail = match[4]!;
    const s = settings(tail);
    const quoted = /"((?:[^"\\]|\\.)*)"\s*$/.exec(tail);
    return {
        node: match[1]!,
        kind: match[2]!,
        state: match[3] as CorePlugin['state'],
        latency: Number(s.get('latency')) || 0,
        late: Number(s.get('late')) || 0,
        editor: s.get('editor') === 'open',
        confined: s.get('confined') === 'yes',
        said: quoted ? quoted[1]!.replace(/\\(.)/g, '$1') : '',
    };
}

/** The rate in kHz as people read it: `48 kHz`, `44.1 kHz`. */
export function formatRate(rate: number): string {
    const khz = rate / 1000;
    // 22050 is 22.05 kHz, not 22.1; 44100 stays 44.1.
    return `${Number(khz.toFixed(2))} kHz`;
}

/** What the engine calls its output while there was no card yet (`NOWHERE` in `core/oj/src/sound.rs`). */
export const NO_CARD = 'No sound card';

/** One sentence of what the card is doing, for a tooltip or a screen reader. */
export function describeAudio(audio: CoreAudio): string {
    if (audio.device === NO_CARD) return `${NO_CARD}: everything runs, and it is heard as soon as one is plugged in.`;
    const parts = [
        `Plays on ${audio.device === 'null' ? 'no sound card (the null device)' : audio.device}`,
        `${formatRate(audio.rate)}, ${audio.channels === 1 ? 'mono' : `${audio.channels} channels`}`,
        `${audio.latencyMs.toFixed(0)} ms ahead`,
        audio.underruns === 0
            ? 'no dropouts'
            : `${audio.underruns} dropout${audio.underruns === 1 ? '' : 's'} (${((audio.silent / audio.rate) * 1000).toFixed(0)} ms of silence)`,
    ];
    const lost = audio.losses ? ` ${audio.losses.card} went away ${audio.losses.count === 1 ? 'once' : `${audio.losses.count} times`}, last at ${clock(audio.losses.at)}.` : '';
    const job = audio.job ? ` ${describeJob(audio.job)}` : '';
    return `${parts.join(', ')}.${lost}${job}${audio.muted ? ' Held: the patch runs, the card is given silence.' : ''}`;
}

/** A note as `played` says it: `on 60 0.8`, `off 60`, `off all`, with `channel=` when set. */
export interface CoreNote {
    what: 'on' | 'off' | 'all' | 'bend' | 'cc';
    key?: number;
    velocity?: number;
    amount?: number;
    controller?: number;
    channel?: number;
    /** The row of the computer's keyboard a key was played on, 1 to 3: a `keys.in` gives it on `row<n>` too. */
    row?: number;
}

/** Read the words after `played <node> `. `null` for what this client does not show. */
export function parseNote(words: readonly string[]): CoreNote | null {
    const plain = words.filter((w) => !w.includes('='));
    const channelWord = words.find((w) => w.startsWith('channel='));
    const channel = channelWord ? Number(channelWord.slice('channel='.length)) : undefined;
    const rowWord = words.find((w) => w.startsWith('row='));
    const row = rowWord ? Number(rowWord.slice('row='.length)) : undefined;
    const onRow = row ? { row } : {};
    const [what, a, b] = plain;
    const n = (text: string | undefined) => (text === undefined ? undefined : Number(text));
    switch (what) {
        case 'on':
            return { what: 'on', key: n(a), velocity: n(b), channel, ...onRow };
        case 'off':
            return a === 'all' ? { what: 'all', channel } : { what: 'off', key: n(a), channel, ...onRow };
        case 'bend':
            return { what: 'bend', amount: n(a), channel };
        case 'cc':
            return { what: 'cc', controller: n(a), amount: n(b), channel };
        default:
            return null;
    }
}

/** The note request for a key going down or up. Velocity is 0 to 1. */
export function noteLine(node: string, note: CoreNote): string {
    const channel = note.channel ? ` channel=${note.channel}` : '';
    const row = note.row ? ` row=${note.row}` : '';
    switch (note.what) {
        case 'on':
            return `note ${node} on ${note.key} ${round(note.velocity ?? 0.8)}${channel}${row}`;
        case 'off':
            return `note ${node} off ${note.key}${channel}${row}`;
        case 'all':
            return `note ${node} off all${channel}`;
        case 'bend':
            return `note ${node} bend ${round(note.amount ?? 0)}${channel}`;
        case 'cc':
            return `note ${node} cc ${note.controller} ${round(note.amount ?? 0)}${channel}`;
    }
}

function round(value: number): string {
    return String(Math.round(Math.min(1, Math.max(-1, value)) * 1000) / 1000);
}

/** The MIDI bytes of a Web MIDI message as the `midi` note request takes them (hex). */
export function midiLine(node: string, bytes: ArrayLike<number>): string | null {
    if (bytes.length === 0 || bytes.length > 3) return null;
    const status = bytes[0]! & 0xf0;
    // Notes, controllers and bends: what a keys.in or midi.in takes. Clock,
    // sysex and aftertouch are left out rather than refused one by one.
    if (status !== 0x80 && status !== 0x90 && status !== 0xb0 && status !== 0xe0) return null;
    const hex = Array.from(bytes, (b) => (b & 0xff).toString(16).padStart(2, '0')).join(' ');
    return `note ${node} midi ${hex}`;
}

/** `time <heard> <made> <rate>`. */
export interface CoreTime {
    heard: number;
    made: number;
    rate: number;
}

export function parseTimeLine(rest: string): CoreTime | null {
    const [heard, made, rate] = rest.split(/\s+/).map(Number);
    if (![heard, made, rate].every((n) => Number.isFinite(n))) return null;
    return { heard: heard!, made: made!, rate: rate! };
}

/** Samples of a sound output, its sides beside each other, from a frame of the audio clock on. */
export interface CorePiece {
    frame: number;
    rate: number;
    channels: number;
    samples: Float32Array;
}

/** Read what `tap` answers: `<node.port> <frame> <rate> <channels> <samples as base64, or - for none>`. */
export function parsePiece(rest: string): CorePiece | null {
    const [, ...words] = rest.split(' ');
    const [frame, rate, channels] = words.map(Number);
    const text = words[3];
    if (text === undefined || ![frame, rate, channels].every((n) => Number.isFinite(n))) return null;
    const bytes = fromBase64(text === '-' ? '' : text);
    return { frame: frame!, rate: rate!, channels: channels!, samples: new Float32Array(bytes.buffer, 0, Math.floor(bytes.length / 4)) };
}

/** A stored blob as a constant names it. */
interface BlobRef {
    hash: string;
    name: string;
}

const HASH = /^[0-9a-f]{64}$/;

/** Read `blob:<hash>[:name]`; `null` when the text is not one. */
export function parseBlobRef(text: string): BlobRef | null {
    if (!text.startsWith('blob:')) return null;
    const rest = text.slice('blob:'.length);
    const colon = rest.indexOf(':');
    const hash = colon < 0 ? rest : rest.slice(0, colon);
    const name = colon < 0 ? '' : rest.slice(colon + 1);
    if (!HASH.test(hash)) return null;
    if (name && !/^[A-Za-z0-9._-]+$/.test(name)) return null;
    return { hash, name };
}

export function printBlobRef(ref: BlobRef): string {
    return ref.name ? `blob:${ref.hash}:${ref.name}` : `blob:${ref.hash}`;
}

/** What a sound is called on the screen: never by its address. */
export const soundCalled = ({ hash, name }: BlobRef): string => name || `Sound ${hash.slice(0, 4)}`;

/** A file name as a blob's name may hold it: letters, digits, `.`, `_` and `-`. */
export function blobName(fileName: string): string {
    const cleaned = fileName
        .normalize('NFKD')
        .replace(/[^\x20-\x7e]/g, '')
        .replace(/[^A-Za-z0-9._-]+/g, '-')
        .replace(/-+\./g, '.')
        .replace(/^-+|-+$/g, '')
        .slice(0, 80);
    return cleaned || 'sample';
}

/** A `missing blob:<hash>[:name] (read by a.sample, b.sample)` line. */
export interface MissingBlob extends BlobRef {
    readers: string[];
}

/** A missing blob with its name and the inputs that read it, where the engine did not say: a page's engine says the hash alone. */
export function whereNamed(missing: MissingBlob, patch: CoreDoc, song: CoreDoc): MissingBlob {
    const named = (doc: CoreDoc) =>
        [...doc.nodes].flatMap(([id, node]) => [...node.sets].flatMap(([port, value]) => {
            const ref = parseBlobRef(value);
            return ref?.hash === missing.hash ? [{ reader: `${id}.${port}`, name: ref.name }] : [];
        }));
    const inPatch = named(patch);
    return {
        ...missing,
        name: missing.name || [...inPatch, ...named(song)].find(({ name }) => name)?.name || '',
        readers: missing.readers.length ? missing.readers : inPatch.map(({ reader }) => reader),
    };
}

export function parseMissingLine(rest: string): MissingBlob | null {
    const match = /^(\S+)(?:\s+\(read by ([^)]*)\))?/.exec(rest.trim());
    if (!match) return null;
    const ref = parseBlobRef(match[1]!);
    if (!ref) return null;
    const readers = match[2] ? match[2].split(',').map((r) => r.trim()).filter(Boolean) : [];
    return { ...ref, readers };
}

/** The most bytes one `blob` piece may carry. */
export const BLOB_PIECE = 384 * 1024;
/** The most bytes a blob may hold. */
export const BLOB_MAX = 256 * 1024 * 1024;

/** Lowercase hex SHA-256 of some bytes, the name the core gives them. */
export async function sha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string> {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const digest = await crypto.subtle.digest('SHA-256', view as unknown as BufferSource);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The `blob` lines that carry some bytes, in order, each made when it is asked for. */
export function* blobLines(hash: string, bytes: Uint8Array): Generator<string> {
    if (bytes.length === 0) yield `blob ${hash} 0 0`;
    for (let offset = 0; offset < bytes.length; offset += BLOB_PIECE) {
        const piece = bytes.subarray(offset, offset + BLOB_PIECE);
        yield `blob ${hash} ${bytes.length} ${offset} ${toBase64(piece)}`;
    }
}

/** Where the bytes of a stored blob lie: beside the patch, in the shared folder, with Openjammer itself, or nowhere here. */
export type StoredWhere = 'here' | 'shared' | 'shipped' | 'missing';

/** One blob of the project's library, as `blobs` lists it. */
export interface StoredBlob {
    hash: string;
    /** Bytes of its file; 0 when it is missing, and for a shipped sound in a page, whose size is known once it is fetched. */
    size: number;
    where: StoredWhere;
    /** The name the patch gives it (`kick.wav`), or `''` when nothing names it. */
    name: string;
    /** The inputs that read it, as `node.port`. */
    readers: string[];
}

/** Read a `stored <hash> <size> here|shared|shipped|missing "<name>" <readers|->` line (after `stored `). */
export function parseStoredLine(rest: string): StoredBlob | null {
    const [hash, size, where, name, readers] = words(rest);
    if (!hash || !/^[0-9a-f]{64}$/.test(hash) || !name) return null;
    if (where !== 'here' && where !== 'shared' && where !== 'shipped' && where !== 'missing') return null;
    const bytes = Number(size);
    if (!Number.isFinite(bytes) || bytes < 0) return null;
    return {
        hash,
        size: bytes,
        where,
        name: unquoteText(name),
        readers: !readers || readers === '-' ? [] : readers.split(',').filter(Boolean),
    };
}
