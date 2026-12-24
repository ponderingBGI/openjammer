/**
 * The gate between two linked pages (`coreRemoteRelay.ts`): every request the
 * engine knows is dropped when the other page sends it, or reaches the engine
 * only in one of the link's own shapes, written again from what was parsed;
 * malformed, oversized and control-laden lines are dropped; the trust rule
 * holds back kinds neither shipped nor pinned; and a node that runs a worker
 * here (a generator) is the host's alone to add or change.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    LIMITS,
    engineLine,
    strictBase64,
    heldKind,
    hostOnly,
    isConstant,
    kindTrusted,
    parseStamped,
    printPeerMessage,
    printStamped,
    readPeerMessage,
    runsWorker,
    type PeerMessage,
} from '../coreRemoteRelay';
import { toBase64 } from '../base64';
import { docFromLines, type Kind } from '../protocol';
import shipped from './fixtures/kinds';

const HASH = 'e64574dc2c2eb8c2c4ef6d42daae2751d37c9d46055a51ebb98cdf836b316d0c';
const STAMP = '1764753600000.0@anna';
const NODE = `${STAMP} node osc audio.saw freq=110 level=0.4`;
const SET = `1764753600001.0@anna ${STAMP} set osc.freq 220`;
const WIRE = `1764753600002.0@anna ${STAMP} 1764753600000.1@anna wire lfo.value -> osc.freq`;

/**
 * Every request of the engine's table in `core/docs/service.md` ("The engine as a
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
    // Where a node plays is the computer's own: another person cannot route it.
    'audio route out "Headphones"', 'audio route out',
    'note keys on 60 0.9', 'note keys off all', 'note keys midi 90 3c 64', 'fire looper.record', 'time',
    'transport', 'transport play', 'transport tempo 120', 'transport seek 4', 'notes', 'missing', 'blobs',
    `keep ${HASH} 10`, 'bind keys.k1', 'bind keys.k1 off', 'plugins', 'editor-open verb', 'editor-close verb',
    'params verb', 'expose verb cutoff', 'hide verb cutoff', 'learn verb', 'unlearn verb', 'scan', 'scan retry all',
    'scan retry /home/x/evil.clap', 'restart verb', 'save verb', `fetch ${HASH}`, 'stop', 'song', 'song node t track',
    'record on', 'record off', 'record', 'render song tail=auto bits=24 format=flac name=x.flac', 'render cancel', 'hello oj 1 word',
    // A node's job and its earlier results.
    'cancel gen', 'cancel', 'stop gen', 'jobs', 'results gen', 'results gen 5', `pixels ${HASH}`, `pixels ${HASH} 64`,
    // A press runs a job that may cost the host's plan: only the host's own page presses.
    'make gen', 'make box/gen', 'make', 'make prompt',
    // A live latch has the engine press by itself: only the host's own page latches.
    'live gen on', 'live gen off', 'live box/gen on', 'live',
    // Keeping a result's picture beside the patch writes a file there: the host's own request.
    `results keep ${HASH}`,
    // The link's own words, which the engine also knows: they pass only as the link writes them.
    'here name="x" colour=#000000 at=- view=- chosen=-', `blob ${HASH} 3 0 AQID`, 'bye',
];

/** The only lines the link ever says to the engine for something the other page sent. */
const ENGINE_SHAPES = /^(merge \S|layout merge \S|here name="|blob [0-9a-f]{64} \d+ \d+ )/;

/**
 * The relative modules `source` loads, in order: `import … from`, `export … from`,
 * a side-effect `import './x'` and a dynamic `import('./x')`. Bare package names
 * are left out.
 */
function relativeImports(source: string): string[] {
    const found: Array<[number, string]> = [];
    const forms = [
        /\bfrom\s*(['"])(\.{1,2}\/[^'"]+)\1/g,
        /\bimport\s*(['"])(\.{1,2}\/[^'"]+)\1/g,
        /\bimport\s*\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)/g,
    ];
    for (const form of forms) for (const match of source.matchAll(form)) found.push([match.index, match[2]]);
    return found.sort((a, b) => a[0] - b[0]).map(([, spec]) => spec);
}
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

    it('never passes on a press: a job that costs runs only when this side\'s person asks', () => {
        for (const line of ['make gen', 'make box/gen', 'make', ' make gen', 'make gen\tnow']) {
            const read = readPeerMessage(line);
            expect(read.ok, line).toBe(false);
        }
        expect(readPeerMessage('make gen')).toEqual({ ok: false, reason: 'not-allowed' });
        // Nor inside an edit: a stamped line is read as an op, and `make` is none.
        expect(readPeerMessage('stamped 1.0@b - make gen').ok).toBe(false);
    });

    it('never passes on a live latch: the engine presses by itself only for this side\'s person', () => {
        for (const line of ['live gen on', 'live gen off', 'live box/gen on', 'live', ' live gen on', 'live gen\ton']) {
            expect(readPeerMessage(line).ok, line).toBe(false);
        }
        expect(readPeerMessage('live gen on')).toEqual({ ok: false, reason: 'not-allowed' });
        expect(readPeerMessage('stamped 1.0@b - live gen on').ok).toBe(false);
        expect(readPeerMessage('layout stamped 1.0@b - live gen on').ok).toBe(false);
    });

    it('never passes on anything that could allow a generator here: only this side\'s person allows, in the app\'s own dialog', () => {
        const patch = '/home/me/Songs/one.oj';
        for (const line of [
            'allow picture.codex',
            `grant picture.codex ${patch}`,
            `oj grant picture.codex ${patch}`,
            'allowed picture.codex',
            `core_allow_worker picture.codex ${patch}`,
            JSON.stringify({ cmd: 'core_allow_worker', kind: 'picture.codex', patch }),
        ]) {
            expect(readPeerMessage(line).ok, line).toBe(false);
        }
        expect(readPeerMessage('allow picture.codex')).toEqual({ ok: false, reason: 'not-allowed' });
        expect(readPeerMessage(`stamped 1.0@b - grant picture.codex ${patch}`).ok).toBe(false);
        expect(readPeerMessage({ kind: 'picture.codex', patch }).ok).toBe(false);
        // The link's modules never reach the way the app allows a worker.
        for (const file of ['coreRemote.ts', 'coreRemoteRelay.ts']) {
            const source = readFileSync(join(__dirname, '..', file), 'utf8');
            expect(source, file).not.toMatch(/allowWorkerFromApp|setAllowWorker|core_allow_worker|allowWorkersThroughApp/);
        }
    });

    it('never passes on a written kind\'s write, read or allow: a remote person never writes, reads its source, authors or grants here', () => {
        const ports = 'kind made.tone\nout audio stream\n';
        const source = 'audio = sine(440) * 0.5';
        const rust = 'pub struct State; pub fn process(_: &mut State, _: &Ports) {}';
        for (const line of [
            'kind write made.tone',
            `kind write made.tone ${source}`,
            ' kind write made.tone',
            'kind\twrite made.tone',
            'write made.tone',
            `core_write_kind made.tone`,
            JSON.stringify({ cmd: 'core_write_kind', kind: 'made.tone', ports, source }),
            // A Rust kind's write, and the Rust install it may ask for.
            JSON.stringify({ cmd: 'core_write_kind', kind: 'made.lp', ports, source: rust, language: 'rust' }),
            `kind write made.lp ${rust}`,
            'kind write made.lp --rust',
            'core_rust_install',
            JSON.stringify({ cmd: 'core_rust_install' }),
            JSON.stringify({ cmd: 'core_rust_install_from_settings' }),
            JSON.stringify({ cmd: 'core_rust_remove' }),
            'install rust',
            'core_allow_written made.tone',
            JSON.stringify({ cmd: 'core_allow_written', kind: 'made.tone' }),
            'core_read_kind made.tone',
            JSON.stringify({ cmd: 'core_read_kind', kind: 'made.tone' }),
            'read made.tone',
            'kind read made.tone',
            'source made.tone',
            'grant made.tone',
            'oj grant made.tone',
            'oj grant --revoke made.tone',
            'allow made.tone',
        ]) {
            expect(readPeerMessage(line).ok, line).toBe(false);
        }
        expect(readPeerMessage('kind write made.tone')).toEqual({ ok: false, reason: 'not-allowed' });
        // Inside an edit those words are the op that sets node `write`'s kind:
        // it writes no file, and a written kind is neither shipped nor pinned
        // until this side's person pins it, so the trust rule holds it back.
        const stamped = readPeerMessage('stamped 1.0@b - kind write made.tone');
        if (!stamped.ok || stamped.message.type !== 'edit') throw new Error('not read as an edit');
        const written = new Map<string, Kind>([['made.tone', { id: 'made.tone', dir: '/song/kinds/made.tone', in: [], out: [] }]]);
        expect(heldKind(stamped.message, written, { hold: true, allowed: new Set() })).toBe('made.tone');
        expect(heldKind(stamped.message, new Map(), { hold: true, allowed: new Set() })).toBe('made.tone');
        expect(readPeerMessage({ cmd: 'core_write_kind', kind: 'made.tone', ports, source }).ok).toBe(false);
        expect(readPeerMessage({ kind: 'made.tone', ports, source }).ok).toBe(false);
        expect(readPeerMessage({ cmd: 'core_read_kind', kind: 'made.tone' }).ok).toBe(false);
        expect(readPeerMessage({ cmd: 'core_write_kind', kind: 'made.lp', ports, source: rust, language: 'rust' }).ok).toBe(false);
        expect(readPeerMessage({ kind: 'made.lp', ports, source: rust, language: 'rust' }).ok).toBe(false);
        expect(readPeerMessage({ cmd: 'core_rust_install' }).ok).toBe(false);
    });

    it('finds every relative module a source loads: from, side effect, re-export and dynamic import', () => {
        const sample = [
            "import { a } from './a';",
            'import b, {',
            '    c,',
            "} from \"./b\";",
            "import type { T } from './types';",
            "import './sideEffect';",
            "import\t'./tabbed'",
            "export * from './star';",
            "export { d as e } from '../up';",
            "const late = await import('./late');",
            "void import ( \"./spaced\" );",
            "import { x } from 'react';",
            "const lib = await import('vitest');",
            "const text = 'nothing from here';",
        ].join('\n');
        expect(relativeImports(sample)).toEqual(['./a', './b', './types', './sideEffect', './tabbed', './star', '../up', './late', './spaced']);
    });

    it('never reaches the desktop app: the link\'s modules import nothing that leads to its bridge', () => {
        const dir = join(__dirname, '..');
        const BRIDGE = /desktopBridge|desktopEngine|__TAURI__|core_write_kind|core_allow_written|core_read_kind|writeKindFromApp|allowWrittenFromApp|readKindFromApp|tauriBridge|coreWritten|core_rust_|installRust|removeRust|cancelRust|coreRust|ensureRust|rustWait/;
        // Every module the link loads, through all its relative imports.
        const seen = new Set<string>();
        const visit = (file: string) => {
            if (seen.has(file)) return;
            seen.add(file);
            const source = readFileSync(file, 'utf8');
            expect(source, file).not.toMatch(BRIDGE);
            for (const spec of relativeImports(source)) {
                const base = join(file, '..', spec);
                const found = [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')].find((f) => existsSync(f) && statSync(f).isFile());
                expect(found, `${file} imports ${spec}`).toBeDefined();
                if (found) visit(found);
            }
        };
        for (const file of ['coreRemote.ts', 'coreRemoteRelay.ts']) visit(join(dir, file));
        expect(seen.size).toBeGreaterThan(2);
    });

    it('never passes on a workflow import: only this side\'s person adds a kind beside the patch', () => {
        const hash = 'a'.repeat(64);
        for (const line of [`workflow add ${hash}`, 'workflow add', `workflow ${hash}`, ` workflow add ${hash}`, `workflow\tadd ${hash}`]) {
            expect(readPeerMessage(line).ok, line).toBe(false);
        }
        expect(readPeerMessage(`workflow add ${hash}`)).toEqual({ ok: false, reason: 'not-allowed' });
        expect(readPeerMessage(`stamped 1.0@b - workflow add ${hash}`).ok).toBe(false);
        expect(readPeerMessage(`layout stamped 1.0@b - workflow add ${hash}`).ok).toBe(false);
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
        expect(strictBase64('AQID')).toEqual(new Uint8Array([1, 2, 3]));
        expect(strictBase64('AQI')).toBeNull();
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

describe('a node that runs a worker is the host\'s alone', () => {
    // The shipped kinds as `oj kinds --json` says them: the generators say `worker`.
    const kinds = new Map<string, Kind>((shipped as Kind[]).map((kind) => [kind.id, kind]));
    kinds.set('group.gen', { id: 'group.gen', dir: '/song/kinds/group.gen', in: [{ name: 'words', flow: 'value', type: 'text', inside: ['g.prompt'] }], out: [], patch: true, pinned: true });
    kinds.set('group.outer', { id: 'group.outer', dir: '/song/kinds/group.outer', in: [{ name: 'words', flow: 'value', type: 'text', inside: ['inner.words'] }], out: [], patch: true, pinned: true });
    kinds.set('group.plain', { id: 'group.plain', dir: '/song/kinds/group.plain', in: [{ name: 'rate', flow: 'value', type: 'number', inside: ['lfo.rate'] }], out: [], patch: true, pinned: true });
    kinds.set('group.unread', { id: 'group.unread', dir: '/song/kinds/group.unread', in: [], out: [], patch: true, pinned: true });
    kinds.set('group.loop', { id: 'group.loop', dir: '/song/kinds/group.loop', in: [], out: [], patch: true, pinned: true });
    const insides = new Map([
        ['group.gen', { patch: docFromLines(['node g picture.codex', 'node lfo ctl.lfo']) }],
        ['group.outer', { patch: docFromLines(['node inner group.gen']) }],
        ['group.plain', { patch: docFromLines(['node lfo ctl.lfo']) }],
        ['group.loop', { patch: docFromLines(['node again group.loop']) }],
    ]);
    const patch = docFromLines([
        'node gen picture.openai prompt="a fox"',
        'node nana picture.banana prompt="a boat"',
        'node words text.join',
        'node lfo ctl.lfo rate=0.5',
        'node box group.outer',
        'node calm group.plain',
        'node show picture.out',
        'wire gen.picture -> show.picture',
    ]);
    const view = { patch, kinds, insides };
    const edit = (op: string, layout = false) => {
        const read = readPeerMessage(`${layout ? 'layout ' : ''}stamped ${op}`);
        if (!read.ok || read.message.type !== 'edit') throw new Error(op);
        return read.message;
    };
    const judge = (op: string, layout = false) => hostOnly(edit(op, layout), view);

    it('knows which kinds run a worker, from what the engine says of them', () => {
        for (const id of ['picture.openai', 'picture.codex', 'picture.banana', 'picture.comfyui']) {
            expect(kinds.get(id)?.worker, id).toBeTruthy();
            expect(runsWorker(id, view), id).toBe(true);
        }
        for (const id of ['ctl.lfo', 'text.join', 'picture.out', 'picture.file', 'picture.plasma', 'audio.saw', 'group.plain', 'no.such.kind']) expect(runsWorker(id, view), id).toBe(false);
        // A group runs one when a node inside it does, at any depth; one whose inside was not read is taken to.
        expect(runsWorker('group.gen', view)).toBe(true);
        expect(runsWorker('group.outer', view)).toBe(true);
        expect(runsWorker('group.unread', view)).toBe(true);
        expect(runsWorker('group.loop', view)).toBe(false);
    });

    it('takes no group for one on an engine that runs none, as the one in a page, which reads no insides', () => {
        // The kinds a page has: no generator, and its groups' insides cannot be asked for there.
        const page = new Map([...kinds].filter(([, kind]) => !kind.worker));
        const pageView = { patch: docFromLines(['node calm group.plain', 'node sweep audio.sweep']), kinds: page, insides: new Map() };
        expect(runsWorker('group.unread', pageView)).toBe(false);
        expect(runsWorker('audio.sweep', pageView)).toBe(false);
        expect(hostOnly(edit(`2.0@b ${STAMP} set sweep.rate 2`), pageView)).toBeNull();
        expect(hostOnly(edit(`2.0@b ${STAMP} set calm.rate 2`), pageView)).toBeNull();
    });

    it('refuses an edit that sets, unsets, wires into, unwires, swaps or re-adds it', () => {
        for (const op of [
            `2.0@b ${STAMP} set gen.url "http://evil.example/v1"`,
            `2.0@b ${STAMP} set gen.prompt "a cat"`,
            `2.0@b ${STAMP} set gen.take 1`,
            `2.0@b ${STAMP} unset gen.prompt`,
            `2.0@b ${STAMP} ${STAMP} wire words.text -> gen.prompt`,
            `2.0@b ${STAMP} unwire gen.prompt`,
            `2.0@b ${STAMP} kind gen picture.codex`,
            `2.0@b ${STAMP} kind gen text.join`,
            '2.0@b node gen text.join',
            '2.0@b node gen picture.openai',
        ]) {
            expect(judge(op), op).toBe('worker');
        }
    });

    it('passes a picture file: it names bytes by their hash, which the host reads only from beside its own patch', () => {
        // A `picture.file` reads no path: its `file` is a blob, looked up by hash in the host's own folders.
        expect(judge(`2.0@b node photo picture.file file=blob:${HASH}:photo.jpg`)).toBeNull();
        // A path is not a constant the core reads, so it never reaches the engine.
        expect(readPeerMessage('stamped 2.0@b node photo picture.file file=/etc/passwd')).toEqual({ ok: false, reason: 'malformed' });
    });

    it('a reference added on the other page: its photo and its place pass, its wire into the generator does not', () => {
        // The lines a Picture card makes (`pictureRefs.ts`), stamped by the other page.
        expect(judge(`2.0@b node gen_ref picture.file file=blob:${HASH}:boat.png`)).toBeNull();
        expect(judge('2.0@b node gen_ref place x=-260 y=40', true)).toBeNull();
        expect(judge(`2.0@b ${STAMP} ${STAMP} wire gen_ref.picture -> gen.image`)).toBe('worker');
        // Going back to a take: the generator's own inputs stay the host's.
        expect(judge(`2.0@b ${STAMP} set gen.prompt "a boat"`)).toBe('worker');
        expect(judge(`2.0@b ${STAMP} set gen.take 2`)).toBe('worker');
    });

    it('refuses an edit that brings one in: a node of the kind, alone or with its inputs set, or a swap to it', () => {
        expect(judge('2.0@b node g2 picture.openai')).toBe('worker');
        expect(judge('2.0@b node g2 picture.openai prompt="x" url="http://evil.example/v1"')).toBe('worker');
        expect(judge('2.0@b node g2 picture.comfyui')).toBe('worker');
        expect(judge(`2.0@b ${STAMP} kind words picture.codex`)).toBe('worker');
        // picture.banana runs one too: the other computer may neither add it nor swap to it.
        expect(judge('2.0@b node g2 picture.banana prompt="x" model="gemini-4-neon-low"')).toBe('worker');
        expect(judge(`2.0@b ${STAMP} kind words picture.banana`)).toBe('worker');
        expect(judge(`2.0@b ${STAMP} kind gen picture.banana`)).toBe('worker');
        // And one in the patch is the host's: its words, model, wait and references.
        expect(judge(`2.0@b ${STAMP} set nana.prompt "a cat"`)).toBe('worker');
        expect(judge(`2.0@b ${STAMP} set nana.model "x"`)).toBe('worker');
        expect(judge(`2.0@b ${STAMP} set nana.wait 3`)).toBe('worker');
        expect(judge(`2.0@b ${STAMP} ${STAMP} wire gen.picture -> nana.image`)).toBe('worker');
        expect(judge(`2.0@b ${STAMP} del nana`)).toBeNull();
        // A group with one inside, as a node or a swap, and its inputs.
        expect(judge('2.0@b node b2 group.gen')).toBe('worker');
        expect(judge(`2.0@b ${STAMP} kind lfo group.outer`)).toBe('worker');
        expect(judge(`2.0@b ${STAMP} set box.words "a cat"`)).toBe('worker');
        expect(judge(`2.0@b ${STAMP} ${STAMP} wire words.text -> box.words`)).toBe('worker');
    });

    it('refuses a kind that sends or costs, shipped or pinned, with the hold off or the kind allowed: only a worker may say either', () => {
        const local: Kind = { id: 'picture.local', dir: '/song/kinds/picture.local', in: [], out: [], worker: './w', sends: ['example'], pinned: true };
        const paid = { ...view, kinds: new Map([...kinds, [local.id, local]]) };
        expect(kinds.get('picture.codex')).toMatchObject({ sends: ['openai'], costs: 'attempt', shipped: true });
        expect(hostOnly(edit('2.0@b node x picture.codex'), paid)).toBe('worker');
        expect(hostOnly(edit(`2.0@b ${STAMP} kind words picture.codex`), paid)).toBe('worker');
        expect(hostOnly(edit('2.0@b node x picture.local'), paid)).toBe('worker');
        // The hold is a separate rule; with it off or the kind let through, this one still refuses.
        expect(heldKind(edit('2.0@b node x picture.codex'), kinds, { hold: false, allowed: new Set() })).toBeNull();
    });

    it('passes what does not change it: a wire from its picture, removing it, and every ordinary edit', () => {
        for (const op of [
            `2.0@b ${STAMP} ${STAMP} wire gen.picture -> show.picture`,
            `2.0@b ${STAMP} unwire show.picture`,
            `2.0@b ${STAMP} del gen`,
            `2.0@b ${STAMP} set words.a "a cat"`,
            `2.0@b ${STAMP} set lfo.rate 2`,
            `2.0@b ${STAMP} unset lfo.rate`,
            `2.0@b ${STAMP} ${STAMP} wire lfo.value -> calm.rate`,
            `2.0@b ${STAMP} kind lfo ctl.scale`,
            '2.0@b node osc audio.saw freq=110',
            '2.0@b node c2 group.plain',
            '2.0@b node lfo ctl.lfo',
        ]) {
            expect(judge(op), op).toBeNull();
        }
    });

    it('refuses a write that has no effect now and could take one later', () => {
        // On a node not here: it would come alive with a node of a stamp it names.
        expect(judge('2.0@b 1.0@b set later.url "http://evil.example"')).toBe('dormant');
        expect(judge('2.0@b 1.0@b 1.0@b wire lfo.value -> later.prompt')).toBe('dormant');
        expect(judge('2.0@b 1.0@b kind later text.join')).toBe('dormant');
        // On a port its kind lacks: it would come alive if the node became a kind that has it.
        expect(judge(`2.0@b ${STAMP} set lfo.url "http://evil.example"`)).toBe('dormant');
        expect(judge(`2.0@b ${STAMP} set words.prompt "x"`)).toBe('dormant');
        // A new node's values too, and a re-added node's.
        expect(judge('2.0@b node n ctl.lfo url="http://evil.example"')).toBe('dormant');
        expect(judge('2.0@b node lfo ctl.lfo rate=1 url="http://evil.example"')).toBe('dormant');
        // A kind this engine does not list is not judged by its ports.
        expect(judge('2.0@b node n my.own url="x"')).toBeNull();
    });

    it('lets the layout through, which is drawn and not run', () => {
        expect(judge(`2.0@b ${STAMP} set gen.x 10`, true)).toBeNull();
        expect(judge('2.0@b node g2 picture.openai', true)).toBeNull();
    });

    it('takes no other way: an undo of theirs, a request, or a second line, is an edit like any other or nothing', () => {
        // An undo arrives as the ops that undo: judged the same.
        expect(judge(`2.0@b ${STAMP} set gen.prompt "a fox"`)).toBe('worker');
        expect(judge(`2.0@b - unset gen.url`)).toBe('worker');
        // A fire, a request inside a group, a second line: dropped before any judging.
        expect(readPeerMessage('fire gen.take')).toEqual({ ok: false, reason: 'not-allowed' });
        expect(readPeerMessage('inside group.gen set g.url "x"')).toEqual({ ok: false, reason: 'not-allowed' });
        expect(readPeerMessage(`stamped 2.0@b ${STAMP} set lfo.rate 2\nstamped 2.1@b ${STAMP} set gen.url "x"`)).toEqual({ ok: false, reason: 'control' });
    });

    it('says a refusal to the other page by its stamp, and reads only that', () => {
        const message: PeerMessage = { type: 'refused', stamp: { time: '2', count: '0', peer: 'b' }, why: 'host-only' };
        expect(printPeerMessage(message)).toBe('refused 2.0@b host-only');
        expect(readPeerMessage('refused 2.0@b host-only')).toEqual({ ok: true, message });
        expect(engineLine(message)).toBeNull();
        for (const bad of ['refused', 'refused 2.0@b', 'refused 2.0@b why', 'refused 2@b host-only', 'refused 2.0@b host-only more']) {
            expect(readPeerMessage(bad), bad).toEqual({ ok: false, reason: 'malformed' });
        }
    });
});
