/**
 * The agent's tools on a real engine: `oj serve` on a patch, on the null
 * device, with the graph store attached as the page attaches it in core mode.
 * Every tool is called through `runCoreTool`, the way the streamed call and
 * the host bridge reach it; the patch file and the person's undo history say
 * what happened.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Skips without it.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { useArrangementStore } from '../../store/arrangementStore';
import { useHistoryStore } from '../../store/historyStore';
import { attachCoreGraph, type CoreGraphBinding } from '../../core/coreGraph';
import { CoreSession } from '../../core/CoreSession';
import { _resetCoreModeForTests } from '../../core/coreSwitch';
import { docFromLines } from '../../core/protocol';
import { NodeSocket } from '../../core/__tests__/nodeSocket';
import { _resetCoreToolRuns, AUTHOR_ON_CORE, coreBinding, runCoreTool, WRITE_OFF_DESKTOP, WRITE_OVER_LINK, WRITTEN } from '../coreTools';
import { useCoreRemote } from '../../core/coreRemoteStore';
import { bridgeAnswer } from '../bridgeListener';
import type { AgentToolCall } from '../types';

const CORE = join(process.cwd(), 'core');
const OJ = ['target/release/oj', 'target/debug/oj'].map((path) => join(CORE, path)).find((path) => existsSync(path));

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(what: string, read: () => T | undefined | false, ms = 20_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
        const value = read();
        if (value !== undefined && value !== false) return value;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await wait(20);
    }
}

const START = [
    'node clock ctl.transport bpm=100 autoplay=0',
    'node osc audio.sine freq=220 level=0.5',
    'node out audio.out',
    'wire osc.audio -> out.audio',
];

describe.skipIf(!OJ)('the agent\'s tools on a served patch', () => {
    let dir = '';
    let patchFile = '';
    let engine: ChildProcess | null = null;
    let page: CoreSession;
    let binding: CoreGraphBinding;

    const patchNow = () => docFromLines(readFileSync(patchFile, 'utf8').split('\n'));
    const songFile = () => (existsSync(`${patchFile}.song`) ? docFromLines(readFileSync(`${patchFile}.song`, 'utf8').split('\n')) : null);
    const tool = (call: AgentToolCall | { name: string; args: unknown }, side: 'stream' | 'bridge' = 'stream') => runCoreTool(call as AgentToolCall, side, binding);
    const history = () => useHistoryStore.getState();

    /**
     * What a test needs in the patch, whatever ran before it: each `node`
     * line that is not there, each `set` that differs and each `wire` that is
     * not so are asked for, out of the history, which is then cleared.
     */
    const given = async (lines: string[]) => {
        await binding.applyEdit((model) => lines.flatMap((line) => {
            const node = line.match(/^node (\S+) /);
            if (node) return model.patch.nodes.has(node[1]!) ? [] : [line];
            const set = line.match(/^set (\S+)\.(\S+) (\S+)$/);
            if (set) return model.patch.nodes.get(set[1]!)?.sets.get(set[2]!) === set[3] ? [] : [line];
            const wire = line.match(/^wire (\S+) -> (\S+)$/);
            if (wire) {
                const was = model.patch.wires.get(wire[2]!);
                return was === wire[1] ? [] : was ? [`unwire ${wire[2]}`, line] : [line];
            }
            return [line];
        }), 'test fixture', { record: false });
        await binding.idle();
        history().clear();
    };

    beforeAll(async () => {
        _resetCoreModeForTests(true);
        useArrangementStore.getState().setArrangement(null);
        dir = mkdtempSync(join(tmpdir(), 'oj-agent-'));
        patchFile = join(dir, 'set.oj');
        writeFileSync(patchFile, `${START.join('\n')}\n`);
        engine = spawn(OJ!, ['serve', patchFile, '--ws', '127.0.0.1:0', '--device', 'null', '--latency', '40', '--muted'], { cwd: dir, stdio: 'ignore' });
        const [url, word] = await until('the door', () => {
            const text = existsSync(`${patchFile}.ws`) ? readFileSync(`${patchFile}.ws`, 'utf8').trim() : '';
            return text.includes(' ') ? (text.split(/\s+/) as [string, string]) : undefined;
        });
        page = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        binding = attachCoreGraph(page);
        await page.connect();
        await binding.idle();
    }, 90_000);

    beforeEach(() => {
        _resetCoreToolRuns();
        history().clear();
    });

    afterAll(async () => {
        if (page?.status === 'live') await page.request('stop');
        page?.close();
        binding?.detach();
        engine?.kill();
        await wait(200);
        _resetCoreModeForTests(undefined);
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('is what the page uses while it runs on the core', () => {
        expect(coreBinding()).toBe(binding);
    });

    it('lists the kinds the engine knows with their ports, and the patch as the engine holds it', async () => {
        const kinds = await tool({ name: 'list_node_types', args: {} });
        const lowpass = (kinds.data as Array<{ type: string; ports: Array<{ name: string }> }>).find((k) => k.type === 'audio.lowpass');
        expect(lowpass?.ports.map((p) => p.name)).toEqual(['audio', 'cutoff', 'audio']);
        const graph = await tool({ name: 'get_graph', args: {} });
        expect(graph.data).toMatchObject({ engine: 'core', connections: [{ id: 'out.audio', sourceNodeId: 'osc', sourcePortId: 'audio', targetNodeId: 'out', targetPortId: 'audio' }] });
        const found = await tool({ name: 'find_nodes', args: { type: 'audio.out' } });
        expect((found.data as Array<{ id: string }>).map((n) => n.id)).toEqual(['out']);
    });

    it('adds a node as one step of the person\'s undo, which Ctrl+Z takes back and redo puts again', async () => {
        const added = await tool({ name: 'add_node', args: { type: 'audio.lowpass', id: 'lp', initialData: { cutoff: 700 }, position: { x: 300, y: 80 } } });
        expect(added).toMatchObject({ ok: true, nodeId: 'lp', summary: 'Added lp (audio.lowpass).' });
        expect(patchNow().nodes.get('lp')?.sets.get('cutoff')).toBe('700');
        expect(history().entries).toHaveLength(1);
        expect(history().entries[0]!.label).toBe('Agent: add audio.lowpass');
        history().undo();
        await until('the node taken back', () => !patchNow().nodes.has('lp'));
        history().redo();
        await until('the node put again', () => patchNow().nodes.get('lp')?.sets.get('cutoff') === '700');
        await binding.idle();
        expect(useHistoryStore.getState().cursor).toBe(1);
    }, 30_000);

    it('applies a batch whole, as one step of undo, and shows it on the canvas', async () => {
        await given(['node lp audio.lowpass', 'set osc.freq 220']);
        const result = await tool({
            name: 'batch_apply',
            args: {
                calls: [
                    { name: 'add_node', args: { type: 'audio.saw', id: 'saw', initialData: { freq: 110 } } },
                    { name: 'add_node', args: { type: 'audio.gain', id: 'amp', initialData: { gain: 0.5 } } },
                    { name: 'add_connection', args: { sourceNodeId: 'saw', sourcePortId: 'audio', targetNodeId: 'amp', targetPortId: 'audio' } },
                    { name: 'add_connection', args: { sourceNodeId: 'amp', sourcePortId: 'audio', targetNodeId: 'lp', targetPortId: 'audio' } },
                    { name: 'update_node_data', args: { nodeId: 'osc', data: { freq: 330 } } },
                ],
            },
        });
        expect(result.ok).toBe(true);
        expect(result.summary).toContain('one Ctrl+Z');
        const patch = patchNow();
        expect(patch.wires.get('lp.audio')).toBe('amp.audio');
        expect(patch.nodes.get('osc')?.sets.get('freq')).toBe('330');
        expect(history().entries).toHaveLength(1);
        await binding.idle();
        const { useGraphStore } = await import('../../store/graphStore');
        expect(useGraphStore.getState().nodes.has('saw')).toBe(true);
        expect(useGraphStore.getState().connections.has('lp.audio')).toBe(true);
        // One Ctrl+Z takes the whole batch back.
        history().undo();
        await until('the batch taken back', () => {
            const now = patchNow();
            return !now.nodes.has('saw') && !now.nodes.has('amp') && now.nodes.get('osc')?.sets.get('freq') === '220';
        });
        await binding.idle();
        expect(useGraphStore.getState().nodes.has('saw')).toBe(false);
    }, 30_000);

    it('applies nothing of a batch the engine refuses, records nothing, and tells the agent why', async () => {
        const before = readFileSync(patchFile, 'utf8');
        const result = await tool({
            name: 'batch_apply',
            args: {
                calls: [
                    { name: 'add_node', args: { type: 'audio.lowpass', id: 'a' } },
                    { name: 'add_node', args: { type: 'audio.lowpass', id: 'b' } },
                    { name: 'add_connection', args: { sourceNodeId: 'a', sourcePortId: 'audio', targetNodeId: 'b', targetPortId: 'audio' } },
                    // A feedback loop: the compiler refuses it, so the whole batch goes.
                    { name: 'add_connection', args: { sourceNodeId: 'b', sourcePortId: 'audio', targetNodeId: 'a', targetPortId: 'audio' } },
                ],
            },
        });
        expect(result.ok).toBe(false);
        expect(result.summary).toMatch(/the engine refused it, so nothing was applied: .+/);
        await binding.idle();
        const now = patchNow();
        expect(now.nodes.has('a') || now.nodes.has('b')).toBe(false);
        expect(history().entries).toHaveLength(0);
        // The file holds the take-back too; what runs is as before.
        expect(docFromLines(before.split('\n')).nodes.size).toBe(now.nodes.size);
        const answer = bridgeAnswer(result);
        expect(answer.ok).toBe(false);
        expect(answer.error).toContain('nothing was applied');
    });

    it('asks for nothing when a call of a batch cannot be built', async () => {
        const result = await tool({ name: 'batch_apply', args: { calls: [{ name: 'add_node', args: { type: 'audio.saw', id: 'x1' } }, { name: 'add_connection', args: { sourceNodeId: 'x1', sourcePortId: 'audio', targetNodeId: 'out', targetPortId: 'nope' } }] } });
        expect(result.ok).toBe(false);
        expect(result.summary).toContain("call 1 (add_connection) cannot be done, so nothing was applied: add_connection: out (audio.out) has no input 'nope'");
        expect(patchNow().nodes.has('x1')).toBe(false);
        expect(history().entries).toHaveLength(0);
    });

    it('builds a plan under its refs as one step, and validates one by the engine\'s rules first', async () => {
        await given(['node lp audio.lowpass']);
        const plan = {
            nodes: [{ ref: 'wob', type: 'ctl.lfo', params: { rate: 3 } }, { ref: 'tone', type: 'audio.saw' }, { ref: 'mon', type: 'audio.out' }],
            // `lp` is a node of the patch already.
            wires: [{ from: { ref: 'tone', port: 'audio' }, to: { ref: 'lp', port: 'audio' } }, { from: { ref: 'lp', port: 'audio' }, to: { ref: 'mon', port: 'audio' } }],
        };
        const checked = await tool({ name: 'validate_plan', args: plan });
        expect(checked.data).toEqual([]);
        const bad = await tool({ name: 'validate_plan', args: { nodes: [{ ref: 'z', type: 'audio.zz' }], wires: [] } });
        expect((bad.data as Array<{ code: string }>).map((e) => e.code)).toEqual(['UNKNOWN_TYPE', 'NO_SOUND']);
        const emitted = await tool({ name: 'emit_plan', args: plan });
        expect(emitted.ok).toBe(true);
        expect(emitted.data).toMatchObject({ ids: { wob: 'wob', tone: 'tone', mon: 'mon' }, validatorErrors: [], divergence: false });
        expect(patchNow().wires.get('lp.audio')).toBe('tone.audio');
        expect(patchNow().nodes.get('wob')?.sets.get('rate')).toBe('3');
        expect(history().entries).toHaveLength(1);
    });

    it('sets and takes away a value, unwires and removes, each one step', async () => {
        await given(['node lp audio.lowpass', 'set lp.cutoff 700', 'node tone audio.saw', 'wire tone.audio -> lp.audio']);
        expect((await tool({ name: 'update_node_data', args: { nodeId: 'lp', data: { cutoff: null } } })).ok).toBe(true);
        expect(patchNow().nodes.get('lp')?.sets.has('cutoff')).toBe(false);
        expect((await tool({ name: 'remove_connection', args: { connectionId: 'lp.audio' } })).summary).toBe('Unwired lp.audio.');
        expect(patchNow().wires.has('lp.audio')).toBe(false);
        expect((await tool({ name: 'remove_node', args: { nodeId: 'tone' } })).ok).toBe(true);
        expect(patchNow().nodes.has('tone')).toBe(false);
        expect(history().entries.map((e) => e.label)).toEqual(['Agent: set lp', 'Agent: disconnect', 'Agent: delete tone']);
        const missing = await tool({ name: 'remove_node', args: { nodeId: 'tone' } });
        expect(missing).toMatchObject({ ok: false, summary: "remove_node: there is no node 'tone'" });
    });

    it('shares one history with the person: their edit and the agent\'s undo in the order they were made', async () => {
        const { useGraphStore } = await import('../../store/graphStore');
        useGraphStore.getState().updateNodeData('osc', { freq: 440 });
        await binding.idle();
        await tool({ name: 'update_node_data', args: { nodeId: 'osc', data: { level: 0.25 } } });
        expect(history().entries.map((e) => e.label)).toEqual(['Set value', 'Agent: set osc']);
        history().undo();
        await until('the agent\'s value taken back', () => !patchNow().nodes.get('osc')?.sets.has('level') || patchNow().nodes.get('osc')?.sets.get('level') === '0.5');
        expect(patchNow().nodes.get('osc')?.sets.get('freq')).toBe('440');
        history().undo();
        await until('the person\'s value taken back', () => patchNow().nodes.get('osc')?.sets.get('freq') === '220');
    }, 30_000);

    it('answers a call that comes both streamed and through the bridge with one run', async () => {
        const call = { name: 'add_node', args: { type: 'ctl.lfo', id: 'twice' } };
        const [a, b] = await Promise.all([tool(call, 'stream'), tool(call, 'bridge')]);
        expect(a).toBe(b);
        expect(history().entries).toHaveLength(1);
        // The same call made again by the agent is a second run.
        const again = await tool(call, 'bridge');
        expect(again.ok).toBe(false);
        expect(again.summary).toContain("there is a node 'twice' already");
        expect(await tool(call, 'stream')).toBe(again);
        expect(patchNow().nodes.has('twice')).toBe(true);
    });

    it('reads a live level with watch: the sound out\'s meters, and those a node\'s sound reaches', async () => {
        await given(['node wob ctl.lfo rate=3']);
        // The meters say what the last thirtieth of a second held: read until the sine is heard.
        let signal = await tool({ name: 'get_signal', args: { nodeId: 'out' } });
        const end = Date.now() + 10_000;
        while (!(signal.data as { hasSignal: boolean }).hasSignal && Date.now() < end) {
            await wait(100);
            _resetCoreToolRuns();
            signal = await tool({ name: 'get_signal', args: { nodeId: 'out' } });
        }
        expect(signal.data).toMatchObject({ nodeId: 'out', hasSignal: true });
        expect((signal.data as { peak: number }).peak).toBeGreaterThan(0.01);
        const via = await tool({ name: 'get_signal', args: { nodeId: 'osc' } });
        expect(via.data).toMatchObject({ via: 'out' });
        const lfo = await tool({ name: 'get_signal', args: { nodeId: 'wob', port: 'value' } });
        expect(Object.keys((lfo.data as { read: object }).read)).toEqual(['wob.value']);
        const wrong = await tool({ name: 'get_signal', args: { nodeId: 'osc', port: 'audio' } });
        expect(wrong.ok).toBe(false);
    }, 30_000);

    it('diagnoses the engine and a node from what the engine says', async () => {
        await given(['node wob ctl.lfo rate=3']);
        const all = await tool({ name: 'get_diagnostics', args: {} });
        expect(all.data).toMatchObject({ engine: 'core', filesInUse: true, missingBlobs: [] });
        expect((all.data as { audio: string }).audio).toContain('device="null"');
        const node = await tool({ name: 'get_diagnostics', args: { nodeId: 'osc' } });
        expect(node.data).toMatchObject({ found: true, kind: 'audio.sine', wiredOut: ['audio -> out.audio'], reachesSoundOut: true });
        const lone = await tool({ name: 'get_diagnostics', args: { nodeId: 'wob' } });
        expect(lone.summary).toContain('nothing it gives reaches an audio.out');
        // A refusal the engine said is in the log, under the scope `core`.
        await tool({ name: 'add_connection', args: { sourceNodeId: 'osc', sourcePortId: 'audio', targetNodeId: 'osc', targetPortId: 'freq' } });
        const logs = await tool({ name: 'get_logs', args: { scope: 'core' } });
        expect(logs.ok).toBe(true);
    });

    it('reads the device the engine plays on, moves its latency, and leaves the microphone to the person', async () => {
        const read = await tool({ name: 'get_settings', args: {} });
        expect(read.data).toMatchObject({ engine: 'core', outputDevice: 'null', latencyMs: 40 });
        const moved = await tool({ name: 'update_settings', args: { patch: { latencyMs: 80, inputDevice: 'default' } } });
        expect(moved.ok).toBe(false);
        expect(moved.data).toMatchObject({ applied: ['latencyMs'], settings: { latencyMs: 80 } });
        expect(moved.summary).toContain('opening a sound input is the person\'s own choice');
        // Not an edit of the patch: the answer says Ctrl+Z does not take it back, and the history holds nothing.
        expect(moved.summary).toContain('not in the undo history');
        expect(moved.data).toMatchObject({ undoable: false });
        expect(history().entries).toHaveLength(0);
        const hint = await tool({ name: 'update_settings', args: { patch: { latencyHint: 'balanced' } } });
        expect(hint.data).toMatchObject({ applied: ['latencyMs'], settings: { latencyMs: 40 } });
    });

    it('says why authoring a node is not offered on the core, and asks the engine to export the song', async () => {
        expect(await tool({ name: 'author_code_node', args: { name: 'x', source: 'process = _;' } })).toMatchObject({ ok: false, summary: AUTHOR_ON_CORE });
        // No song yet: the engine renders nothing and says why, and nothing is written at outPath.
        const exported = await tool({ name: 'export_song', args: { outPath: join(dir, 'x.wav'), sampleRate: 48000, bitDepth: '16', format: 'wav', tail: { mode: 'auto' } } });
        expect(exported.ok).toBe(false);
        expect(exported.summary).toMatch(/^export_song: .*(song|clip|transport)/);
        expect(existsSync(join(dir, 'x.wav'))).toBe(false);
    });

    it('edits the song beside the patch through the timeline, one step of undo, and reads it back', async () => {
        const empty = await tool({ name: 'describe_arrangement', args: {} });
        expect(empty.summary).toBe('No song is open on the timeline yet.');
        // The person's own edit before it stays in the history: starting the song does not clear it.
        await tool({ name: 'update_node_data', args: { nodeId: 'osc', data: { level: 0.4 } } });
        expect(history().entries.map((e) => e.label)).toEqual(['Agent: set osc']);
        // What the core's song does not hold is refused before anything changes.
        const envelope = await tool({ name: 'edit_timeline', args: { verbs: [{ kind: 'compound', verbs: [{ kind: 'setClipEnvelope', clipId: 'x', envelope: [] }] }] } });
        expect(envelope.ok).toBe(false);
        expect(useArrangementStore.getState().arrangement).toBeNull();
        const edited = await tool({ name: 'edit_timeline', args: { verbs: [{ kind: 'addTrack', track: { name: 'Bass', clips: [] } }] } });
        expect(edited.ok).toBe(true);
        expect(history().entries.map((e) => e.label)).toEqual(['Agent: set osc', 'Agent: edit timeline']);
        const song = await until('the track in the song file', () => {
            const s = songFile();
            return s && [...s.nodes.values()].some((n) => n.kind === 'track' && n.sets.get('name') === '"Bass"') ? s : undefined;
        });
        expect([...song.nodes.values()].find((n) => n.kind === 'song')).toBeDefined();
        // The song started at the transport's tempo: the transport was not moved.
        expect(patchNow().nodes.get('clock')?.sets.get('bpm')).toBe('100');
        const read = await tool({ name: 'describe_arrangement', args: {} });
        expect((read.data as { text: string }).text).toContain('Bass');
        expect(read.data).toMatchObject({ core: { automation: expect.stringContaining(':output:gain') } });
        expect((read.data as { core: { notOnTheCore: object } }).core.notOnTheCore).not.toHaveProperty('automation');
        // Automation is on the core: a lane of the track's gain lands in the song as an automation node, and one undo takes it back.
        const bass = useArrangementStore.getState().arrangement!.tracks.find((t) => t.name === 'Bass')!;
        const lane = { id: 'bass_gain', ref: `${bass.ref}:output:gain`, param: 0, state: 'Play', interp: 'Linear', points: [{ tick: 0, value: -12 }, { tick: 960, value: 0 }] };
        const laned = await tool({ name: 'edit_timeline', args: { verbs: [{ kind: 'addAutomationLane', trackId: bass.id, index: 0, lane }] } });
        expect(laned.ok).toBe(true);
        const written = await until('the lane in the song file', () => [...(songFile()?.nodes.values() ?? [])].find((n) => n.kind === 'automation'));
        expect(written.sets.get('target')).toBe('"gain"');
        expect(written.sets.get('points')).toBe('"0:-12 960:0"');
        expect(written.sets.get('interp')).toBe('"Linear"');
        history().undo();
        await until('the lane taken back', () => ![...(songFile()?.nodes.values() ?? [])].some((n) => n.kind === 'automation'));
        expect([...(songFile()?.nodes.values() ?? [])].some((n) => n.kind === 'track' && n.sets.get('name') === '"Bass"')).toBe(true);
        expect(history().cursor).toBe(history().entries.length - 1);
        const steps = history().cursor;
        history().undo();
        await until('the track taken back', () => ![...(songFile()?.nodes.values() ?? [])].some((n) => n.kind === 'track' && n.sets.get('name') === '"Bass"'));
        expect(history().cursor).toBe(steps - 1);
    }, 30_000);

    describe('write_node', () => {
        /** What the fake app was asked, command by command. */
        let asked: Array<{ command: string; args?: Record<string, unknown> }> = [];

        /**
         * The desktop app as the page sees it: `core_write_kind` puts the two
         * files in `kinds/<kind>/` beside the served patch, as the app does
         * (`kind.sig` first); any other command is refused, and recorded.
         */
        const app = () => {
            (window as unknown as { __TAURI__?: unknown }).__TAURI__ = {
                core: {
                    invoke: async (command: string, args?: Record<string, unknown>) => {
                        asked.push({ command, args });
                        if (command !== 'core_write_kind') throw 'not offered here';
                        const folder = join(dir, 'kinds', String(args!.kind));
                        mkdirSync(folder, { recursive: true });
                        writeFileSync(join(folder, 'kind.sig'), String(args!.source));
                        writeFileSync(join(folder, 'kind.oj'), String(args!.ports));
                        return null;
                    },
                },
                event: { listen: async () => () => {} },
            };
        };

        beforeEach(() => {
            asked = [];
            app();
        });

        afterAll(() => {
            delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
            useCoreRemote.setState({ status: 'off' });
        });

        const tremolo = { name: 'trem', ports: 'kind anything\nin audio stream\nin rate value default=4 min=0.1 max=20\nout audio stream fail=bypass', source: 'audio = audio * (0.5 + 0.5 * sine(rate))' };

        it('writes the kind through the app, places one node of it in one step of undo, and allows nothing', async () => {
            const done = await tool({ name: 'write_node', args: tremolo }, 'bridge');
            expect(done.summary).toBe(WRITTEN);
            expect(done.ok).toBe(true);
            // Written once, through the app's write alone: no path, no allow.
            expect(asked.map((a) => a.command)).toEqual(['core_write_kind']);
            expect(asked[0]!.args).toEqual({ kind: 'made.trem', ports: 'kind made.trem\nin audio stream\nin rate value default=4 min=0.1 max=20\nout audio stream fail=bypass\n', source: `${tremolo.source}\n`, language: 'sig' });
            expect(readdirSync(join(dir, 'kinds', 'made.trem')).sort()).toEqual(['kind.oj', 'kind.sig']);
            // One node of it, in the patch file, as one step of undo labelled as add_node labels one.
            const placed = await until('the node in the patch file', () => [...patchNow().nodes].find(([, n]) => n.kind === 'made.trem')?.[0]);
            expect(done.nodeId).toBe(placed);
            expect(binding.model().kinds.get('made.trem')).toMatchObject({ written: true, allowed: false });
            expect(history().entries.map((e) => e.label)).toEqual(['Agent: add made.trem']);
            // Again: a new version, and no second node.
            const again = await tool({ name: 'write_node', args: { ...tremolo, source: 'audio = audio * (0.25 + 0.75 * sine(rate))' } }, 'bridge');
            expect(again).toMatchObject({ ok: true, summary: WRITTEN, nodeId: placed });
            expect([...patchNow().nodes.values()].filter((n) => n.kind === 'made.trem')).toHaveLength(1);
            expect(history().entries).toHaveLength(1);
            expect(asked.map((a) => a.command)).toEqual(['core_write_kind', 'core_write_kind']);
            // Ctrl+Z takes the node away; the folder stays.
            history().undo();
            await until('the node taken back', () => ![...patchNow().nodes.values()].some((n) => n.kind === 'made.trem'));
            expect(existsSync(join(dir, 'kinds', 'made.trem', 'kind.sig'))).toBe(true);
        }, 30_000);

        it('answers with the compiler\'s error, and places nothing', async () => {
            const broken = await tool({ name: 'write_node', args: { name: 'half', ports: 'in audio stream\nout audio stream', source: 'audio = audio *\n' } }, 'bridge');
            expect(broken.ok).toBe(false);
            expect(broken.summary).toMatch(/^write_node: made\.half does not build: kind\.sig line \d+, column \d+: /);
            expect(broken.data).toMatchObject({ kind: 'made.half', error: { line: expect.any(Number), column: expect.any(Number) } });
            expect([...patchNow().nodes.values()].some((n) => n.kind === 'made.half')).toBe(false);
            expect(history().entries).toHaveLength(0);
            const unknown = await tool({ name: 'write_node', args: { name: 'half', ports: 'in audio stream\nout audio stream', source: 'audio = audio * cutof\n' } }, 'bridge');
            expect(unknown.summary).toContain("there is no 'cutof'");
            expect(asked.map((a) => a.command)).toEqual(['core_write_kind', 'core_write_kind']);
        }, 30_000);

        it('places one node when two calls for one new kind come at once, and answers each for its own version', async () => {
            const twice = { name: 'twice', ports: 'in audio stream\nout audio stream fail=bypass', source: 'audio = audio * 0.5' };
            const [first, second] = await Promise.all([
                tool({ name: 'write_node', args: twice }, 'bridge'),
                tool({ name: 'write_node', args: { ...twice, source: 'audio = audio * 0.25 +' } }, 'bridge'),
            ]);
            expect(first).toMatchObject({ ok: true, summary: WRITTEN });
            // The second is the engine's verdict on its own version, not the first's.
            expect(second).toMatchObject({ ok: false, summary: expect.stringMatching(/^write_node: made\.twice does not build: kind\.sig line 1, /) });
            const third = await tool({ name: 'write_node', args: { ...twice, source: 'audio = audio * 0.75' } }, 'bridge');
            expect(third).toMatchObject({ ok: true, summary: WRITTEN, nodeId: first.nodeId });
            await until('the node in the patch file', () => [...patchNow().nodes.values()].some((n) => n.kind === 'made.twice'));
            expect([...patchNow().nodes.values()].filter((n) => n.kind === 'made.twice')).toHaveLength(1);
            expect(history().entries.map((e) => e.label)).toEqual(['Agent: add made.twice']);
        }, 30_000);

        it('refuses in a page outside the desktop app, and while the patch is linked with another person\'s', async () => {
            delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
            expect(await tool({ name: 'write_node', args: tremolo }, 'bridge')).toMatchObject({ ok: false, summary: WRITE_OFF_DESKTOP });
            app();
            useCoreRemote.setState({ status: 'linked' });
            expect(await tool({ name: 'write_node', args: tremolo }, 'bridge')).toMatchObject({ ok: false, summary: WRITE_OVER_LINK });
            useCoreRemote.setState({ status: 'off' });
            expect(asked).toEqual([]);
            expect(await tool({ name: 'write_node', args: { ...tremolo, name: '../x' } }, 'bridge')).toMatchObject({ ok: false, summary: expect.stringMatching(/^write_node: a name is /) });
            expect(asked).toEqual([]);
            expect(history().entries).toHaveLength(0);
        });
    });
});
