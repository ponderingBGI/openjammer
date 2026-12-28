import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CoreSession } from '../../../../src/core/CoreSession';
import { FakeEngine } from '../../../../src/core/__tests__/fakeEngine';
import shipped from '../../../../src/core/__tests__/fixtures/kinds';
import { parseGlobalFlags } from '../cli';
import { HeadlessPages } from '../headless';
import { ensurePatchFile } from '../ojProcess';
import { decodeWav } from '../wav';

/** Build a valid RIFF/WAVE buffer for testing 16-bit, 24-bit, and 32-bit float decoding. */
function encodeTestWav(channels: readonly Float32Array[], rate: number, format: 'pcm16' | 'pcm24' | 'f32'): Uint8Array {
    const ch = channels.length;
    const frames = channels[0]!.length;
    const bps = format === 'pcm16' ? 16 : format === 'pcm24' ? 24 : 32;
    const bytesPerSample = bps >> 3;
    const dataSize = frames * ch * bytesPerSample;
    const buf = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buf);
    const u8 = new Uint8Array(buf);
    const putStr = (at: number, s: string) => {
        for (let i = 0; i < s.length; i++) u8[at + i] = s.charCodeAt(i);
    };
    putStr(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    putStr(8, 'WAVE');
    putStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, format === 'f32' ? 3 : 1, true);
    view.setUint16(22, ch, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * ch * bytesPerSample, true);
    view.setUint16(32, ch * bytesPerSample, true);
    view.setUint16(34, bps, true);
    putStr(36, 'data');
    view.setUint32(40, dataSize, true);

    let at = 44;
    for (let f = 0; f < frames; f++) {
        for (let c = 0; c < ch; c++) {
            const s = Math.max(-1, Math.min(1, channels[c]![f]!));
            if (format === 'f32') {
                view.setFloat32(at, s, true);
                at += 4;
            } else if (format === 'pcm16') {
                view.setInt16(at, Math.round(s * 32767), true);
                at += 2;
            } else {
                const v = Math.round(s * 8388607);
                u8[at] = v & 0xff;
                u8[at + 1] = (v >> 8) & 0xff;
                u8[at + 2] = (v >> 16) & 0xff;
                at += 3;
            }
        }
    }
    return u8;
}

describe('headless WAV decoder', () => {
    it('decodes PCM 16-bit, PCM 24-bit, and IEEE Float 32-bit stereo WAVs accurately', () => {
        const left = Float32Array.of(0, 0.5, -0.5, 0.25, -0.75);
        const right = Float32Array.of(0.1, -0.2, 0.3, -0.4, 0.5);

        for (const fmt of ['pcm16', 'pcm24', 'f32'] as const) {
            const decoded = decodeWav(encodeTestWav([left, right], 48_000, fmt));
            expect(decoded.rate).toBe(48_000);
            expect(decoded.channels).toHaveLength(2);
            for (let i = 0; i < left.length; i++) {
                expect(decoded.channels[0]![i]).toBeCloseTo(left[i]!, fmt === 'pcm16' ? 3 : 5);
                expect(decoded.channels[1]![i]).toBeCloseTo(right[i]!, fmt === 'pcm16' ? 3 : 5);
            }
        }
    });

    it('rejects malformed WAV buffers cleanly', () => {
        expect(() => decodeWav(new Uint8Array(10))).toThrow(/too short/i);
        expect(() => decodeWav(new Uint8Array(64))).toThrow(/RIFF\/WAVE/i);
    });
});

describe('CLI global flags and patch initialization', () => {
    const dirs: string[] = [];
    afterEach(() => {
        while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
    });

    it('parses --patch, --oj, --kinds, --samples before tool commands', () => {
        const prev = process.env.OPENJAMMER_PATCH;
        const prevSamples = process.env.OPENJAMMER_SAMPLES;
        delete process.env.OPENJAMMER_PATCH;
        delete process.env.OPENJAMMER_SAMPLES;
        try {
            const parsed = parseGlobalFlags(['--patch', 'song.oj', '--oj=/usr/local/bin/oj', '--kinds', './k', '--samples', './lib', 'look', 'patch']);
            expect(parsed).toEqual({
                patch: 'song.oj',
                ojBin: '/usr/local/bin/oj',
                kindsDirs: ['./k'],
                sampleDirs: ['./lib'],
                words: ['look', 'patch'],
            });
            expect(parseGlobalFlags(['--patch'])).toContain('--patch needs a path');
            expect(parseGlobalFlags(['--samples'])).toContain('--samples needs a directory');
        } finally {
            if (prev !== undefined) process.env.OPENJAMMER_PATCH = prev;
            if (prevSamples !== undefined) process.env.OPENJAMMER_SAMPLES = prevSamples;
        }
    });

    it('creates a valid starter .oj patch when the file does not exist', () => {
        const dir = mkdtempSync(join(tmpdir(), 'oj-headless-init-'));
        dirs.push(dir);
        const target = join(dir, 'nested', 'song.oj');
        const created = ensurePatchFile(target);
        expect(existsSync(created)).toBe(true);
        const text = readFileSync(created, 'utf8');
        expect(text).toContain('node clock ctl.transport');
        expect(text).toContain('node out audio.out');
    });
});

describe('HeadlessPages on CoreSession', () => {
    it('authors a multi-instrument song with chords, drums, melody, look, and undo headlessly', async () => {
        const engine = new FakeEngine(['node clock ctl.transport bpm=120 autoplay=0', 'node out audio.out']);
        engine.kinds = (shipped as unknown[]).map((k) => JSON.stringify(k));
        const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: engine.connect, reconnect: false });
        const headless = new HeadlessPages('/tmp/fake-song.oj', {
            engine: {
                patchPath: '/tmp/fake-song.oj',
                session,
                owned: false,
                close: async () => session.close(),
            },
        });

        try {
            const opened = await headless.call('open', {});
            expect(opened.ok).toBe(true);
            expect(opened.text).toContain('Headless Openjammer is open');

            const edited = await headless.call('edit', {
                lines: [
                    'tempo 110',
                    'key D minor',
                    'section 1 4 Verse',
                    'node keys audio.poly',
                    'wire keys.audio -> out.audio',
                    'track pad -> keys',
                    'chords pad 1 | Dm9 | Bbmaj7 | F/A C7 | A7',
                    'set pad.gain -4',
                ].join('\n'),
            });
            expect(edited.ok, edited.text).toBe(true);
            expect(edited.text).toContain('Done.');
            expect(edited.text).toContain('pad in bars 1 to 4');

            const songView = await headless.call('look', { what: 'song' });
            expect(songView.ok).toBe(true);
            expect(songView.text).toContain('tempo 110');
            expect(songView.text).toContain('key D minor');
            expect(songView.text).toContain('section 1 4 Verse');
            expect(songView.text).toContain('track pad -> keys');
            expect(songView.text).toContain('set pad.gain -4');

            const nodeView = await headless.call('look', { what: 'node', of: 'keys' });
            expect(nodeView.ok).toBe(true);
            expect(nodeView.text).toContain('node keys audio.poly');

            const helpView = await headless.call('look', { what: 'lines', of: 'chords' });
            expect(helpView.ok).toBe(true);
            expect(helpView.text).toContain('chords');

            // Undo reverts both the song and the patch cleanly.
            const undone = await headless.call('edit', { lines: 'undo' });
            expect(undone.ok, undone.text).toBe(true);
            expect(undone.text).toBe('Undone.');

            const afterUndo = await headless.call('look', { what: 'song' });
            expect(afterUndo.text).toContain('no music on the timeline');
        } finally {
            await headless.close();
        }
    });

    it('finds kinds by musical synonyms and filters local --samples libraries by BPM, key, and loop', async () => {
        const sampleRoot = mkdtempSync(join(tmpdir(), 'oj-headless-samples-'));
        try {
            mkdirSync(join(sampleRoot, 'Pads'), { recursive: true });
            mkdirSync(join(sampleRoot, 'Drums'), { recursive: true });
            writeFileSync(join(sampleRoot, 'Pads', 'Warm_Analog_Pad_124bpm_Am_Loop.wav'), '');
            writeFileSync(join(sampleRoot, 'Pads', 'Cold_Glass_Pad_90bpm_Dm_Loop.wav'), '');
            writeFileSync(join(sampleRoot, 'Drums', 'Punchy_Kick_OneShot.wav'), '');
            // Circular symlink must terminate cleanly without hanging.
            try {
                symlinkSync(sampleRoot, join(sampleRoot, 'Pads', 'cycle'));
            } catch {
                // Ignore platforms without symlink permission.
            }

            const engine = new FakeEngine(['node clock ctl.transport bpm=120 autoplay=0', 'node out audio.out']);
            engine.kinds = (shipped as unknown[]).map((k) => JSON.stringify(k));
            const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: engine.connect, reconnect: false });
            const headless = new HeadlessPages('/tmp/fake-find.oj', {
                sampleDirs: [sampleRoot],
                engine: {
                    patchPath: '/tmp/fake-find.oj',
                    session,
                    owned: false,
                    close: async () => session.close(),
                },
            });

            try {
                // Musical synonym "beat" ranks audio.drums first (above port-name substring hits)
                const beatRes = await headless.call('find', { what: 'beat' });
                expect(beatRes.ok, beatRes.text).toBe(true);
                expect(beatRes.text.split('\n')[1]).toMatch(/^audio\.drums\b/);

                // Musical synonym "echo" finds audio.delay
                const echoRes = await headless.call('find', { what: 'echo' });
                expect(echoRes.ok, echoRes.text).toBe(true);
                expect(echoRes.text).toContain('audio.delay');

                // Scoped effects search returns effects only
                const fxRes = await headless.call('find', { what: 'effects reverb' });
                expect(fxRes.ok, fxRes.text).toBe(true);
                expect(fxRes.text).toContain('audio.reverb');

                // Sample library faceted search: BPM range + key + loop + text
                const padRes = await headless.call('find', { what: 'sounds warm pad 120-128 Am loop' });
                expect(padRes.ok, padRes.text).toBe(true);
                expect(padRes.text).toContain('Warm_Analog_Pad_124bpm_Am_Loop');
                expect(padRes.text).not.toContain('Cold_Glass_Pad_90bpm_Dm_Loop');
                expect(padRes.text).not.toContain('Punchy_Kick_OneShot');

                // Empty query fails cleanly with guidance
                const empty = await headless.call('find', { what: '' });
                expect(empty.ok).toBe(false);
            } finally {
                await headless.close();
            }
        } finally {
            rmSync(sampleRoot, { recursive: true, force: true });
        }
    });

    it('wires multi-track shared-effect sends cleanly without colliding on target sound input', async () => {
        const engine = new FakeEngine(['node clock ctl.transport bpm=120 autoplay=0', 'node out audio.out']);
        engine.kinds = (shipped as unknown[]).map((k) => JSON.stringify(k));
        const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: engine.connect, reconnect: false });
        const headless = new HeadlessPages('/tmp/fake-share.oj', {
            engine: {
                patchPath: '/tmp/fake-share.oj',
                session,
                owned: false,
                close: async () => session.close(),
            },
        });
        try {
            const edited = await headless.call('edit', {
                lines: [
                    'node keys audio.poly',
                    'node lead audio.pluck',
                    'wire keys.audio -> out.audio',
                    'wire lead.audio -> out.audio',
                    'track pad -> keys',
                    'track mel -> lead',
                    'share room audio.reverb <- pad=0.3 mel=0.35',
                    'chords pad 1 | Dm9',
                    'notes mel 1 D5:4',
                ].join('\n'),
            });
            expect(edited.ok, edited.text).toBe(true);
            // Shared effect voice (`audio.reverb`) must actually be instantiated in the patch before sends wire to it.
            expect([...session.patch.nodes.values()].some((n) => n.kind === 'audio.reverb')).toBe(true);
            // Both sends must be wired into a mixer feeding room (no collision on room's input).
            const songText = await headless.call('look', { what: 'song' });
            expect(songText.ok).toBe(true);
            expect(songText.text).toContain('share room');
            expect(songText.text).toContain('pad=0.3');
            expect(songText.text).toContain('mel=0.35');
        } finally {
            await headless.close();
        }
    });

    it('auto-summarizes and paginates look patch, look song, and read_song on 60-track headless songs without truncating', async () => {
        const engine = new FakeEngine(['node clock ctl.transport bpm=120 autoplay=0', 'node out audio.out']);
        engine.kinds = (shipped as unknown[]).map((k) => JSON.stringify(k));
        const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: engine.connect, reconnect: false });
        const headless = new HeadlessPages('/tmp/fake-60.oj', {
            engine: {
                patchPath: '/tmp/fake-60.oj',
                session,
                owned: false,
                close: async () => session.close(),
            },
        });
        try {
            const editLines: string[] = ['tempo 120', 'section 1 2 Intro'];
            for (let i = 0; i < 45; i++) {
                editLines.push(`node p${i} audio.pluck`, `wire p${i}.audio -> out.audio`, `track t${i} -> p${i}`, `notes t${i} 1 D4:2 A4:2`);
            }
            const edited = await headless.call('edit', { lines: editLines.join('\n') });
            expect(edited.ok, edited.text).toBe(true);

            // look patch auto-summarizes instead of dumping 200+ lines
            const patchRes = await headless.call('look', { what: 'patch' });
            expect(patchRes.ok).toBe(true);
            expect(patchRes.text).toContain('Patch summary:');
            expect(patchRes.text).toContain('audio.pluck: 45');
            expect(patchRes.text).not.toContain('(the rest is left out');

            // look song auto-summarizes + supports track drill-down
            const songRes = await headless.call('look', { what: 'song' });
            expect(songRes.ok).toBe(true);
            expect(songRes.text).toContain('45 tracks (page 1/2)');
            expect(songRes.text).not.toContain('(the rest is left out');

            const trackDrill = await headless.call('look', { what: 'song', of: 't44' });
            expect(trackDrill.ok, trackDrill.text).toBe(true);
            expect(trackDrill.text).toContain('track t44 -> p44');
            expect(trackDrill.text).not.toContain('track t0 -> p0');

            // read_song auto-summarizes page 1/2 and drills down into t44 clip & note ids
            const readSummary = await headless.call('read_song', {});
            expect(readSummary.ok).toBe(true);
            expect(readSummary.text).toContain('Tracks (1–40 of 45, page 1/2, summary):');
            expect(readSummary.text).not.toContain('(the rest is left out');

            const readPage2 = await headless.call('read_song', { page: 2, summary: true });
            expect(readPage2.ok).toBe(true);
            expect(readPage2.text).toContain('Tracks (41–45 of 45, page 2/2, summary):');

            const readFiltered = await headless.call('read_song', { tracks: 't44' });
            expect(readFiltered.ok).toBe(true);
            expect(readFiltered.text).toContain('ref p44');
            expect(readFiltered.text).toContain('• clip ');
            expect(readFiltered.text).not.toContain('ref p0');
        } finally {
            await headless.close();
        }
    });

    it('mints collision-free IDs and preserves meter/tempo maps across fresh reopened HeadlessPages sessions', async () => {
        const engine = new FakeEngine(['node clock ctl.transport bpm=120 autoplay=0', 'node out audio.out']);
        engine.kinds = (shipped as unknown[]).map((k) => JSON.stringify(k));

        // Session 1: author initial song with 3/4 meter and a bar-5 tempo change.
        const session1 = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: engine.connect, reconnect: false });
        const h1 = new HeadlessPages('/tmp/fake-reopen.oj', {
            engine: { patchPath: '/tmp/fake-reopen.oj', session: session1, owned: false, close: async () => session1.close() },
        });
        const { applyOp, emptyDoc, parseOp } = await import('../../../../src/core/protocol');
        const persistedSong = emptyDoc();
        const origSongAtOnce = session1.songAtOnce.bind(session1);
        session1.songAtOnce = async (groups, onUndo) => {
            for (const g of groups) {
                for (const line of g) {
                    const op = parseOp(line.replace(/^song\s+/, ''));
                    if (op) applyOp(persistedSong, op);
                }
            }
            return origSongAtOnce(groups, onUndo);
        };
        try {
            const first = await h1.call('edit', {
                lines: [
                    'meter 6/8',
                    'tempo 1=100 5=130',
                    'node keys audio.poly',
                    'wire keys.audio -> out.audio',
                    'track pad -> keys',
                    'notes pad 1 C4:3 | D4:3',
                ].join('\n'),
            });
            expect(first.ok, first.text).toBe(true);
            const clockSets = session1.patch.nodes.get('clock')?.sets;
            expect(clockSets?.get('per_bar')).toBe('6');
            expect(clockSets?.get('unit')).toBe('8');
            expect(clockSets?.get('map')).toBeTruthy();
        } finally {
            await h1.close();
        }

        // Session 2 (brand new HeadlessPages instance with #mintSeq = 0): reopen same engine & persisted song.
        const session2 = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: engine.connect, reconnect: false });
        session2.loadSong = async () => {
            session2.song.nodes.clear();
            for (const [k, v] of persistedSong.nodes) session2.song.nodes.set(k, { kind: v.kind, sets: new Map(v.sets) });
            return session2.song;
        };
        const h2 = new HeadlessPages('/tmp/fake-reopen.oj', {
            engine: { patchPath: '/tmp/fake-reopen.oj', session: session2, owned: false, close: async () => session2.close() },
        });
        try {
            const looked = await h2.call('look', { what: 'song' });
            expect(looked.ok, looked.text).toBe(true);
            expect(looked.text).toContain('meter 6/8');
            expect(looked.text).toContain('1=100');
            expect(looked.text).toContain('5=130');

            // Adding a new track & clip must never collide with IDs minted in session 1.
            const second = await h2.call('edit', {
                lines: [
                    'node lead audio.pluck',
                    'wire lead.audio -> out.audio',
                    'track mel -> lead',
                    'notes mel 5 E5:3 | G5:3',
                ].join('\n'),
            });
            expect(second.ok, second.text).toBe(true);
            const after = await h2.call('look', { what: 'song' });
            expect(after.text).toContain('track pad -> keys');
            expect(after.text).toContain('track mel -> lead');
        } finally {
            await h2.close();
        }
    });

    it('preserves undo history when deferred wiring referencing a newly created track fails', async () => {
        const engine = new FakeEngine(['node clock ctl.transport bpm=120 autoplay=0', 'node out audio.out']);
        engine.kinds = (shipped as unknown[]).map((k) => JSON.stringify(k));
        const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: engine.connect, reconnect: false });
        const headless = new HeadlessPages('/tmp/fake-late-undo.oj', {
            engine: { patchPath: '/tmp/fake-late-undo.oj', session, owned: false, close: async () => session.close() },
        });
        try {
            // `wire mel.audio -> ghost.audio` is deferred (references newly created track `mel`) and fails because `ghost` does not exist.
            const failed = await headless.call('edit', {
                lines: [
                    'node lead audio.pluck',
                    'wire lead.audio -> out.audio',
                    'track mel -> lead',
                    'notes mel 1 D5:4',
                    'wire mel.audio -> ghost.audio',
                ].join('\n'),
            });
            expect(failed.ok).toBe(false);
            expect(failed.text).toContain('All but the wires from the new track is in.');

            // Undo must still revert the partial patch & song mutations cleanly.
            const undone = await headless.call('edit', { lines: 'undo' });
            expect(undone.ok, undone.text).toBe(true);
            const afterUndo = await headless.call('look', { what: 'song' });
            expect(afterUndo.text).toContain('no music on the timeline');
            expect(session.patch.nodes.has('lead')).toBe(false);
        } finally {
            await headless.close();
        }
    });

    it('refreshes #arrangement when another client edits the shared session and rejects edit_song with unsupported ops upfront', async () => {
        const engine = new FakeEngine(['node clock ctl.transport bpm=120 autoplay=0', 'node out audio.out']);
        engine.kinds = (shipped as unknown[]).map((k) => JSON.stringify(k));
        const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: engine.connect, reconnect: false });
        const headless = new HeadlessPages('/tmp/fake-sync.oj', {
            engine: { patchPath: '/tmp/fake-sync.oj', session, owned: false, close: async () => session.close() },
        });
        try {
            const init = await headless.call('edit', {
                lines: ['tempo 110', 'node keys audio.poly', 'wire keys.audio -> out.audio', 'track pad -> keys', 'notes pad 1 C4:4'].join('\n'),
            });
            expect(init.ok, init.text).toBe(true);

            // Reject edit_song containing both verbs and unsupported ops BEFORE applying any verbs.
            const mixed = await headless.call('edit_song', {
                verbs: [{ kind: 'setTempo', bpm: 145 }],
                ops: [{ kind: 'addNote', clipId: 'c1', pitch: 60, startTick: 0, durationTick: 480 }],
            });
            expect(mixed.ok).toBe(false);
            expect(mixed.text).toContain('ops');
            const still110 = await headless.call('look', { what: 'song' });
            expect(still110.text).toContain('tempo 110');

            // Connect a real second client to the same engine and mutate tempo externally (mirroring song doc in FakeEngine):
            session.song.nodes.set('song', { kind: 'song', sets: new Map([['name', '"shared"'], ['ppq', '960']]) });
            session.song.nodes.set('track-ext', { kind: 'track', sets: new Map([['ref', '"keys"'], ['name', '"External"']]) });
            const other = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: engine.connect, reconnect: false });
            try {
                await other.connect();
                await other.edit(['set clock.bpm 135'], undefined, { together: true });
                // Allow microtask broadcast delivery to the first session.
                await new Promise((r) => setTimeout(r, 10));
            } finally {
                other.close();
            }
            const refreshed = await headless.call('look', { what: 'song' });
            expect(refreshed.ok, refreshed.text).toBe(true);
            expect(refreshed.text).toContain('tempo 135');
            expect(refreshed.text).toContain('External');
        } finally {
            await headless.close();
        }
    });

    it('serializes concurrent edits without losing either mutation and honors canonical export_song bitDepth/sampleRate', async () => {
        const engine = new FakeEngine(['node clock ctl.transport bpm=120 autoplay=0', 'node out audio.out']);
        engine.kinds = (shipped as unknown[]).map((k) => JSON.stringify(k));
        const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: engine.connect, reconnect: false });
        const headless = new HeadlessPages('/tmp/fake-serial.oj', {
            engine: { patchPath: '/tmp/fake-serial.oj', session, owned: false, close: async () => session.close() },
        });
        try {
            const [r1, r2] = await Promise.all([
                headless.call('edit', { lines: 'node k1 audio.poly\nwire k1.audio -> out.audio\ntrack t1 -> k1\nnotes t1 1 C4:4' }),
                headless.call('edit', { lines: 'node k2 audio.pluck\nwire k2.audio -> out.audio\ntrack t2 -> k2\nnotes t2 1 G4:4' }),
            ]);
            expect(r1.ok, r1.text).toBe(true);
            expect(r2.ok, r2.text).toBe(true);
            const looked = await headless.call('look', { what: 'song' });
            expect(looked.text).toContain('track t1 -> k1');
            expect(looked.text).toContain('track t2 -> k2');

            // Verify canonical bitDepth & sampleRate fields are forwarded to the engine render request.
            const origRequest = session.request.bind(session);
            let renderCmd = '';
            session.request = async (line: string) => {
                if (line.startsWith('render ')) {
                    renderCmd = line;
                    return { ok: false, lines: [], reasons: ['stopped in test'] };
                }
                return origRequest(line);
            };
            await headless.call('export_song', { format: 'wav', bitDepth: '16', sampleRate: 44_100 });
            expect(renderCmd).toContain('rate=44100');
            expect(renderCmd).toContain('bits=16');
            expect(renderCmd).toContain('format=wav');

            // Direct patch transport edit (`set clock.bpm 90`) must sync into #arrangement and survive later music edits.
            const bpmEdit = await headless.call('edit', { lines: 'set clock.bpm 90' });
            expect(bpmEdit.ok, bpmEdit.text).toBe(true);
            const moreNotes = await headless.call('edit', { lines: 'notes t1 2 E4:4' });
            expect(moreNotes.ok, moreNotes.text).toBe(true);
            expect(session.patch.nodes.get('clock')?.sets.get('bpm')).toBe('90');
            const afterBpm = await headless.call('look', { what: 'song' });
            expect(afterBpm.text).toContain('tempo 90');
        } finally {
            await headless.close();
        }
    });

    it('preserves raw engine song node names like bass_1 and clip_1 across subsequent edits', async () => {
        const engine = new FakeEngine([
            'node clock ctl.transport bpm=120 autoplay=0',
            'node out audio.out',
            'node bass audio.poly',
            'wire bass.audio -> out.audio',
            'node bass_1 timeline.track',
            'wire clock.beat -> bass_1.clock',
            'wire bass_1.notes -> bass.notes',
        ]);
        engine.kinds = (shipped as unknown[]).map((k) => JSON.stringify(k));
        const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: engine.connect, reconnect: false });
        session.loadSong = async () => {
            session.song.nodes.set('song', { kind: 'song', sets: new Map([['name', '"handwritten"'], ['ppq', '960']]) });
            session.song.nodes.set('src_1', { kind: 'midi', sets: new Map([['len', '3840']]) });
            session.song.nodes.set('note_1', {
                kind: 'note',
                sets: new Map([['of', '"src_1"'], ['at', '0'], ['len', '3840'], ['key', '36'], ['vel', '100']]),
            });
            session.song.nodes.set('bass_1', {
                kind: 'track',
                sets: new Map([['ref', '"bass"'], ['name', '"Bass 1"'], ['order', '0']]),
            });
            session.song.nodes.set('clip_1', {
                kind: 'clip',
                sets: new Map([['track', '"bass_1"'], ['source', '"src_1"'], ['at', '0'], ['len', '3840']]),
            });
            return session.song;
        };
        const sentSongOps: string[] = [];
        const origSongAtOnce = session.songAtOnce.bind(session);
        session.songAtOnce = async (groups, onUndo) => {
            for (const g of groups) sentSongOps.push(...g);
            return origSongAtOnce(groups, onUndo);
        };
        const headless = new HeadlessPages('/tmp/fake-encoded.oj', {
            engine: { patchPath: '/tmp/fake-encoded.oj', session, owned: false, close: async () => session.close() },
        });
        try {
            const edited = await headless.call('edit', { lines: 'notes bass_1 3 C2:4' });
            expect(edited.ok, edited.text).toBe(true);
            // Must keep original engine names `bass_1`, `src_1`, `note_1`, `clip_1` — never replace with `_5f`-encoded duplicates.
            expect(sentSongOps.some((l) => l.includes('del bass_1') || l.includes('bass_5f1'))).toBe(false);
            expect(sentSongOps.some((l) => l.includes('del clip_1') || l.includes('clip_5f1'))).toBe(false);
            expect(sentSongOps.some((l) => l.includes('del src_1') || l.includes('src_5f1'))).toBe(false);
            expect(sentSongOps.some((l) => l.includes('del note_1') || l.includes('note_5f1'))).toBe(false);
            expect(session.patch.nodes.has('bass_1')).toBe(true);
            expect(session.patch.nodes.has('bass_5f1')).toBe(false);
        } finally {
            await headless.close();
        }
    });

    it('applies shared-send automation (plan.moves) and provisions tracks & transport timing in edit_song', async () => {
        const engine = new FakeEngine([
            'node clock ctl.transport bpm=120 autoplay=0',
            'node out audio.out',
            'node keys audio.poly',
            'wire keys.audio -> out.audio',
        ]);
        engine.kinds = (shipped as unknown[]).map((k) => JSON.stringify(k));
        const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: engine.connect, reconnect: false });
        const headless = new HeadlessPages('/tmp/fake-moves-verbs.oj', {
            engine: { patchPath: '/tmp/fake-moves-verbs.oj', session, owned: false, close: async () => session.close() },
        });
        try {
            // 1. edit_song addTrack + setTempo + setTimeSignature must provision timeline.track and sync ctl.transport.
            const verbRes = await headless.call('edit_song', {
                verbs: [
                    { kind: 'addTrack', track: { id: 'pad', ref: 'keys', name: 'Pad', clips: [] } },
                    { kind: 'setTempo', tempoBpm: 98 },
                    { kind: 'setTimeSignature', timeSignature: [3, 4] },
                ],
            });
            expect(verbRes.ok, verbRes.text).toBe(true);
            expect(session.patch.nodes.get('pad')?.kind).toBe('timeline.track');
            expect(session.patch.nodes.get('clock')?.sets.get('bpm')).toBe('98');
            expect(session.patch.nodes.get('clock')?.sets.get('per_bar')).toBe('3');

            // 2. Shared-send automation (`automate room.pad 1=0.1 2=0.6`) must apply plan.moves onto the send's amount port.
            const autoRes = await headless.call('edit', {
                lines: [
                    'share room audio.reverb <- pad=0.2',
                    'automate room.pad 1=0.1 2=0.6',
                ].join('\n'),
            });
            expect(autoRes.ok, autoRes.text).toBe(true);
            const songView = await headless.call('look', { what: 'song' });
            expect(songView.text).toContain('automate');
            expect(songView.text).toContain('1=0.1');
            expect(songView.text).toContain('2=0.6');
        } finally {
            await headless.close();
        }
    });

    it('strips the song prefix when rolling back failed multi-step edits', async () => {
        const engine = new FakeEngine([
            'node clock ctl.transport bpm=120 autoplay=0',
            'node out audio.out',
            'node keys audio.poly',
            'wire keys.audio -> out.audio',
        ]);
        engine.kinds = (shipped as unknown[]).map((k) => JSON.stringify(k));
        const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: engine.connect, reconnect: false });
        const headless = new HeadlessPages('/tmp/fake-rollback.oj', {
            engine: { patchPath: '/tmp/fake-rollback.oj', session, owned: false, close: async () => session.close() },
        });
        try {
            const init = await headless.call('edit', { lines: 'track pad -> keys\nshare room audio.reverb <- pad=0.2' });
            expect(init.ok, init.text).toBe(true);

            // Force the 2nd songAtOnce call (during plan.moves automation) to fail, triggering rollback of the 1st songAtOnce call
            // whose returned undo ops carry a leading `song ` prefix.
            const rollbackGroups: (readonly string[])[] = [];
            let songCalls = 0;
            const origSongAtOnce = session.songAtOnce.bind(session);
            session.songAtOnce = async (groups, onUndo) => {
                songCalls++;
                if (songCalls === 1) {
                    return { ok: true, undo: ['song del clip-99'], reasons: [] };
                }
                if (songCalls === 2) {
                    return { ok: false, undo: [], reasons: ['simulated move failure'] };
                }
                rollbackGroups.push(...groups);
                return origSongAtOnce(groups, onUndo);
            };
            const failed = await headless.call('edit', {
                lines: ['notes pad 1 C4:4', 'automate room.pad 1=0.1 2=0.6'].join('\n'),
            });
            expect(failed.ok).toBe(false);
            expect(rollbackGroups.flat()).toEqual(['del clip-99']);
            expect(rollbackGroups.flat().some((l) => l.startsWith('song '))).toBe(false);
        } finally {
            await headless.close();
        }
    });
});

const REAL_OJ = process.env.OJ_BIN && existsSync(process.env.OJ_BIN) ? process.env.OJ_BIN : undefined;

describe.skipIf(!REAL_OJ)('HeadlessPages end-to-end on real oj engine', () => {
    it('authors, listens to (non-silent LUFS), exports WAV, and undoes a multi-instrument song headlessly', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'oj-headless-e2e-'));
        const patchFile = join(dir, 'cloud-song.oj');
        const headless = new HeadlessPages(patchFile, { ojBin: REAL_OJ });
        try {
            const editRes = await headless.call('edit', {
                lines: [
                    'tempo 120',
                    'key D minor',
                    'section 1 2 Verse',
                    'section 3 4 Chorus',
                    'node keys audio.poly',
                    'node lead audio.pluck',
                    'wire keys.audio -> out.audio',
                    'wire lead.audio -> out.audio',
                    'track pad -> keys',
                    'track mel -> lead',
                    'chords pad 1 x2 | Dm9 | A7',
                    'notes mel 3 D5:1 F5:1 A5:2 | G5:2 E5:2',
                ].join('\n'),
            });
            expect(editRes.ok, editRes.text).toBe(true);

            const heard = await headless.call('listen', {});
            expect(heard.ok, heard.text).toBe(true);
            expect(heard.text).toContain('LUFS');
            expect(heard.text).not.toContain('silent');

            const each = await headless.call('listen', { each: true });
            expect(each.ok, each.text).toBe(true);
            expect(each.text).toContain('Pad (audio.poly)');
            expect(each.text).toContain('Mel (audio.pluck)');
            expect(each.text).not.toContain('silent');

            const exported = await headless.call('export_song', { format: 'wav', bits: '24' });
            expect(exported.ok, exported.text).toBe(true);
            const wavPath = join(dir, 'cloud-song.wav');
            expect(existsSync(wavPath)).toBe(true);
            const decoded = decodeWav(readFileSync(wavPath));
            expect(decoded.rate).toBe(48_000);
            expect(decoded.channels[0]!.length).toBeGreaterThan(48_000 * 4);

            const undone = await headless.call('edit', { lines: 'undo' });
            expect(undone.ok, undone.text).toBe(true);
        } finally {
            await headless.close();
            rmSync(dir, { recursive: true, force: true });
        }
    }, 60_000);
});
