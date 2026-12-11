/**
 * The gate between two linked pages (`coreRemoteRelay.ts`): every request the
 * engine knows is dropped when the other page sends it, or reaches the engine
 * only in one of the link's own shapes, written again from what was parsed;
 * malformed, oversized and control-laden lines are dropped; the trust rule
 * holds back kinds neither shipped nor pinned.
 */

import { describe, expect, it } from 'vitest';
import {
    LIMITS,
    engineLine,
    fromBase64,
    heldKind,
    isConstant,
    kindTrusted,
    parseStamped,
    printPeerMessage,
    printStamped,
    readPeerMessage,
    toBase64,
    type PeerMessage,
} from '../coreRemoteRelay';
import type { Kind } from '../protocol';

const HASH = 'e64574dc2c2eb8c2c4ef6d42daae2751d37c9d46055a51ebb98cdf836b316d0c';
const STAMP = '1764753600000.0@anna';
const NODE = `${STAMP} node osc audio.saw freq=110 level=0.4`;
const SET = `1764753600001.0@anna ${STAMP} set osc.freq 220`;
const WIRE = `1764753600002.0@anna ${STAMP} 1764753600000.1@anna wire lfo.value -> osc.freq`;

/**
 * Every request of the engine's table in `core/README.md` ("The engine as a
 * service"), and the timeline's, as a client would say it.
 */
const ENGINE_REQUESTS = [
    'node x audio.saw', 'del x', 'wire a.out -> b.in', 'unwire b.in', 'set a.in 1', 'unset a.in', 'kind x audio.gain',
    'watch lfo.value', 'unwatch lfo.value', 'pixels show.picture', 'pixels show.picture 64', 'patch',
    'group group.1 voice osc lp', 'ungroup voice', 'inside group.1', 'inside group.1 layout',
    'inside group.1 set lp.cutoff 900', 'inside group.1 layout set lp.x 10', 'inside group.1 in cutoff value -> lp.cutoff',
    'inside group.1 remove in cutoff', 'kinds', 'check', 'layout', 'layout set osc.x 10', 'sync',
    `merge ${NODE}`, `layout merge ${NODE}`, 'who', 'audio', 'audio mute', 'audio unmute', 'devices',
    'audio device null', 'audio input off', 'audio rate 48000', 'audio latency 10',
    'note keys on 60 0.9', 'note keys off all', 'note keys midi 90 3c 64', 'fire looper.record', 'time',
    'transport', 'transport play', 'transport tempo 120', 'transport seek 4', 'notes', 'missing', 'blobs',
    `keep ${HASH} 10`, 'bind keys.k1', 'bind keys.k1 off', 'plugins', 'editor-open verb', 'editor-close verb',
    'params verb', 'expose verb cutoff', 'hide verb cutoff', 'learn verb', 'unlearn verb', 'scan', 'scan retry all',
    'scan retry /home/x/evil.clap', 'restart verb', 'save verb', `fetch ${HASH}`, 'stop', 'song', 'song node t track',
    'record on', 'record off', 'record', 'render song tail=auto bits=24 format=flac name=x.flac', 'render cancel', 'hello oj 1 word',
    // A node's job and its earlier results.
    'stop gen', 'jobs', 'results gen', 'results gen 5', `pixels ${HASH}`, `pixels ${HASH} 64`,
    // The link's own words, which the engine also knows: they pass only as the link writes them.
    'here name="x" colour=#000000 at=- view=- chosen=-', `blob ${HASH} 3 0 AQID`, 'bye',
];

/** The only lines the link ever says to the engine for something the other page sent. */
const ENGINE_SHAPES = /^(merge \S|layout merge \S|here name="|blob [0-9a-f]{64} \d+ \d+ )/;

describe('what the other page may send', () => {
    it('drops every request the engine knows, or passes it only in the link\'s own shape, written anew', () => {
        for (const line of ENGINE_REQUESTS) {
            const read = readPeerMessage(line);
            if (!read.ok) continue;
            // Only the link's own words read: `here` (presence), `missing` (a hash they lack), `blob`, `bye`, `hello`.
            const said = engineLine(read.message);
            if (said === null) {
                expect(['missing', 'bye', 'hello', 'synced'], line).toContain(read.message.type);
                continue;
            }
            expect(said, line).toMatch(ENGINE_SHAPES);
            // Presence is written anew and marked remote; a blob piece is written anew from its bytes
            // (strict base64 reads back to the same text), and `coreRemote.ts` takes it only for a blob this side lacks.
            if (read.message.type === 'here') expect(said, line).not.toBe(line);
        }
        // Each one that is not one of the link's words is dropped as not allowed.
        const notOurs = ENGINE_REQUESTS.filter((line) => !/^(here|missing|blob|bye|hello) /.test(`${line} `));
        for (const line of notOurs) expect(readPeerMessage(line), line).toEqual({ ok: false, reason: 'not-allowed' });
        // The engine's `missing` (no hash) and `hello oj 1 <word>` do not read as the link's.
        expect(readPeerMessage('missing')).toEqual({ ok: false, reason: 'malformed' });
        expect(readPeerMessage('hello oj 1 word')).toEqual({ ok: false, reason: 'malformed' });
    });

    it('takes an edit only with its stamp, and says it to the engine as a merge', () => {
        for (const text of [NODE, SET, WIRE, `1764753600003.0@anna ${STAMP} del osc`, `1.0@b - unset osc.level`, `1.0@b - unwire osc.freq`, `1.0@b ${STAMP} kind osc audio.sine`]) {
            const read = readPeerMessage(`stamped ${text}`);
            expect(read.ok, text).toBe(true);
            if (!read.ok) continue;
            expect(engineLine(read.message)).toBe(`merge ${text}`);
            const layout = readPeerMessage(`layout stamped ${text}`);
            expect(layout.ok && engineLine(layout.message)).toBe(`layout merge ${text}`);
        }
    });

    it('drops an edit that does not read as the core reads it', () => {
        const bad = [
            'node osc audio.saw', // no stamp
            `${STAMP} set osc.freq 220`, // set needs the list of what it is about
            `1.0@b - - set osc.freq 220`, // one list too many
            `1.0@b - wire a.b -> c.d`, // wire needs two lists
            `1@b node x audio.saw`, // a stamp is <time>.<count>@<peer>
            `1.0@ node x audio.saw`,
            `1.0@b/c node x audio.saw`,
            `99999999999999999999999.0@b node x audio.saw`, // more than a u64
            `1.99999999999@b node x audio.saw`, // more than a u32
            `1.0@b node x/y audio.saw`, // a slash is no name
            `1.0@b node x audio.saw freq=inf`,
            `1.0@b node x audio.saw freq=NaN`,
            `1.0@b node x audio.saw freq=0x10`,
            `1.0@b node x audio.saw freq=`,
            `1.0@b node x audio.saw freq=1e39`,
            `1.0@b node x audio.saw prompt="open`,
            `1.0@b node x audio.saw prompt="a\\tb"`,
            `1.0@b node x audio.saw sample=blob:${HASH.slice(1)}`,
            `1.0@b node x audio.saw sample=blob:${HASH}:a/b`,
            `1.0@b - set osc.freq 1 2`,
            `1.0@b - set osc 1`,
            `1.0@b - set osc.freq #1`,
            `1.0@b - wire a.b c.d`,
            `1.0@b - hello osc`,
            `1.0@b`,
            ``,
        ];
        for (const text of bad) expect(readPeerMessage(`stamped ${text}`), text).toEqual({ ok: false, reason: 'malformed' });
        expect(readPeerMessage(`layout ${NODE}`)).toEqual({ ok: false, reason: 'not-allowed' });
    });

    it('reads constants as the core does', () => {
        for (const good of ['0.5', '-1', '+2', '.5', '5.', '1e5', '1E-3', '1,0.5,0', '1,0.5,0,0.2', '"a fox"', '"say \\"hi\\"\\n"', `blob:${HASH}`, `blob:${HASH}:kick.wav`]) {
            expect(isConstant(good), good).toBe(true);
        }
        for (const bad of ['', 'inf', '-inf', 'NaN', '1,2', '1,2,3,4,5', '"', '"a', '"a"b"', '"\\x"', 'blob:', `blob:${HASH.toUpperCase()}`, '1#2', 'nothing', '3.5e38', 'a']) {
            expect(isConstant(bad), bad).toBe(false);
        }
    });

    it('drops control characters, a second line among them, and anything too long', () => {
        expect(readPeerMessage(`stamped ${NODE}\nstop`)).toEqual({ ok: false, reason: 'control' });
        expect(readPeerMessage(`stamped ${NODE}\rstop`)).toEqual({ ok: false, reason: 'control' });
        expect(readPeerMessage(`here name="a"\u0000`)).toEqual({ ok: false, reason: 'control' });
        expect(readPeerMessage(`here name="a\u2028b"`)).toEqual({ ok: false, reason: 'control' });
        expect(readPeerMessage(`stamped 1.0@b node x text.join a="${'a'.repeat(LIMITS.edit)}"`)).toEqual({ ok: false, reason: 'too-long' });
        expect(readPeerMessage(`here name="${'a'.repeat(LIMITS.here)}"`)).toEqual({ ok: false, reason: 'too-long' });
        expect(readPeerMessage('x'.repeat(LIMITS.message + 1))).toEqual({ ok: false, reason: 'too-long' });
        expect(readPeerMessage(`blob ${HASH} ${LIMITS.piece + 3} 0 ${toBase64(new Uint8Array(LIMITS.piece + 3))}`)).toEqual({ ok: false, reason: 'too-long' });
        // Not text at all.
        for (const raw of [new ArrayBuffer(4), null, undefined, 3, { stamped: NODE }]) expect(readPeerMessage(raw)).toEqual({ ok: false, reason: 'not-allowed' });
        // An edit that fits is taken, whatever text it holds.
        expect(readPeerMessage(`stamped 1.0@b node x text.join a="${'é'.repeat(1000)}"`).ok).toBe(true);
    });

    it('reads presence as a stranger\'s, and says it on marked remote', () => {
        const read = readPeerMessage('here name="Ann <b>" colour=#AABBCC at=10,20 view=- chosen=osc,../../etc,lp evil=1 remote=no');
        expect(read.ok).toBe(true);
        if (!read.ok || read.message.type !== 'here') return;
        expect(read.message.presence).toMatchObject({ name: 'Ann <b>', color: '#aabbcc', cursor: { x: 10, y: 20 }, selection: ['osc', '../../etc', 'lp'], remote: true });
        expect(engineLine(read.message)).toBe('here name="Ann <b>" colour=#aabbcc remote=yes at=10,20 view=- chosen=osc,../../etc,lp');
        // A colour that is not #rrggbb, or a pointer that is not two finite numbers, is let go.
        const odd = readPeerMessage('here name="B" colour=red;x at=Infinity,1');
        expect(odd.ok && odd.message.type === 'here' && odd.message.presence).toMatchObject({ color: '#8b5cf6', cursor: null });
    });

    it('reads blob pieces strictly', () => {
        const piece = toBase64(new Uint8Array([1, 2, 3]));
        const read = readPeerMessage(`blob ${HASH} 3 0 ${piece}`);
        expect(read.ok && read.message.type === 'blob' && [...read.message.bytes]).toEqual([1, 2, 3]);
        for (const bad of [
            `blob ${HASH} 3 0 AQID=`,
            `blob ${HASH} 3 0 AQ-D`,
            `blob ${HASH} 2 0 ${piece}`, // more bytes than the size
            `blob ${HASH} 5 3 ${piece}`, // past the end
            `blob ${HASH} -3 0 ${piece}`,
            `blob ${HASH} 3 0`,
            `blob ${HASH} ${LIMITS.blob + 1} 0 ${piece}`,
            `blob ${HASH.slice(2)} 3 0 ${piece}`,
            `blob ${HASH} 3 0 ${piece} more`,
        ]) {
            expect(readPeerMessage(bad), bad).toMatchObject({ ok: false });
        }
        expect(readPeerMessage(`missing ${HASH}`)).toEqual({ ok: true, message: { type: 'missing', hash: HASH } });
        expect(readPeerMessage(`missing ${HASH} extra`)).toEqual({ ok: false, reason: 'malformed' });
        expect(fromBase64('AQID')).toEqual(new Uint8Array([1, 2, 3]));
        expect(fromBase64('AQI')).toBeNull();
    });

    it('writes what it sends from the parsed form, and reads it back the same', () => {
        const messages: PeerMessage[] = [
            { type: 'hello', version: 1 },
            { type: 'synced' },
            { type: 'bye' },
            { type: 'missing', hash: HASH },
            { type: 'blob', hash: HASH, size: 3, offset: 0, bytes: new Uint8Array([1, 2, 3]) },
        ];
        for (const message of messages) expect(readPeerMessage(printPeerMessage(message))).toEqual({ ok: true, message });
        for (const text of [NODE, SET, WIRE]) {
            const edit = parseStamped(text)!;
            expect(printStamped(edit)).toBe(text);
            expect(printPeerMessage({ type: 'edit', layout: false, edit })).toBe(`stamped ${text}`);
        }
        // A stamp is written as the engine writes it.
        expect(printStamped(parseStamped('007.01@b node x audio.saw')!)).toBe('7.1@b node x audio.saw');
    });
});

describe('the trust rule for edits from another computer', () => {
    const kinds = new Map<string, Kind>([
        ['audio.saw', { id: 'audio.saw', dir: '/oj/kinds/audio.saw', in: [], out: [], shipped: true }],
        ['group.1', { id: 'group.1', dir: '/song/kinds/group.1', in: [], out: [], patch: true, pinned: true }],
        ['my.tone', { id: 'my.tone', dir: '/song/kinds/my.tone', in: [], out: [] }],
        ['clap.com.acme.verb', { id: 'clap.com.acme.verb', dir: null, in: [], out: [], plugin: { format: 'clap', id: 'com.acme.verb', name: 'Verb', vendor: 'Acme', instrument: false, installed: true } }],
        ['old.kind', { id: 'old.kind', dir: '/x', in: [], out: [] }],
        ['picture.codex', { id: 'picture.codex', dir: '/oj/kinds/picture.codex', in: [], out: [], worker: 'python3 worker.py', sends: ['openai'], costs: 'attempt', shipped: true }],
        ['picture.local', { id: 'picture.local', dir: '/song/kinds/picture.local', in: [], out: [], worker: './w', sends: ['example'], pinned: true }],
    ]);
    const edit = (op: string, layout = false) => {
        const read = readPeerMessage(`${layout ? 'layout ' : ''}stamped ${op}`);
        if (!read.ok || read.message.type !== 'edit') throw new Error(op);
        return read.message;
    };
    const on = { hold: true, allowed: new Set<string>() };

    it('lets a shipped or a pinned kind in, and holds a plugin, a kind of the project and an unknown kind', () => {
        expect(heldKind(edit('1.0@b node x audio.saw'), kinds, on)).toBeNull();
        expect(heldKind(edit('1.0@b node x group.1'), kinds, on)).toBeNull();
        expect(heldKind(edit('1.0@b node x clap.com.acme.verb'), kinds, on)).toBe('clap.com.acme.verb');
        expect(heldKind(edit('1.0@b - kind x clap.com.acme.verb'), kinds, on)).toBe('clap.com.acme.verb');
        expect(heldKind(edit('1.0@b node x my.tone'), kinds, on)).toBe('my.tone');
        expect(heldKind(edit('1.0@b node x vst3.evil.synth'), kinds, on)).toBe('vst3.evil.synth');
        // An engine too old to say where a kind comes from is read the strict way.
        expect(kindTrusted('old.kind', kinds)).toBe(false);
    });

    it('holds a kind that sends to a service or costs an attempt, even shipped or pinned', () => {
        expect(heldKind(edit('1.0@b node x picture.codex'), kinds, on)).toBe('picture.codex');
        expect(heldKind(edit('1.0@b - kind x picture.codex'), kinds, on)).toBe('picture.codex');
        expect(heldKind(edit('1.0@b node x picture.local'), kinds, on)).toBe('picture.local');
        expect(heldKind(edit('1.0@b node x picture.codex'), kinds, { hold: true, allowed: new Set(['picture.codex']) })).toBeNull();
    });

    it('never holds what brings in no kind, nor the layout, which is drawn and not run', () => {
        expect(heldKind(edit(SET), kinds, on)).toBeNull();
        expect(heldKind(edit(WIRE), kinds, on)).toBeNull();
        expect(heldKind(edit(`1.0@b ${STAMP} del osc`), kinds, on)).toBeNull();
        expect(heldKind(edit('1.0@b node x place', true), kinds, on)).toBeNull();
    });

    it('lets a kind through once allowed, and everything when the setting is off', () => {
        expect(heldKind(edit('1.0@b node x my.tone'), kinds, { hold: true, allowed: new Set(['my.tone']) })).toBeNull();
        expect(heldKind(edit('1.0@b node x clap.com.acme.verb'), kinds, { hold: false, allowed: new Set() })).toBeNull();
    });
});
