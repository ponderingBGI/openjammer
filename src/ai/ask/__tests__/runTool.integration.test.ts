/**
 * The agent's tools on a real engine: `oj serve` on a patch, on the null
 * device, with the graph store attached as the page attaches it in core mode.
 * Every tool is called as an agent calls it; the patch file and the person's
 * undo history say what happened.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Skips without it.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { useArrangementStore } from '../../../store/arrangementStore';
import { useGraphStore } from '../../../store/graphStore';
import { useHistoryStore } from '../../../store/historyStore';
import { wiresInto } from '../../../core/joins';
import { attachCoreGraph, type CoreGraphBinding } from '../../../core/coreGraph';
import { modeNode } from '../../../core/coreKeys';
import { CoreSession } from '../../../core/CoreSession';
import { songEditsSent } from '../../../core/coreSongQueue';
import { attachCoreTransport, useCoreTransport } from '../../../core/coreTransport';
import { keepFree } from '../../../core/keptFree';
import { docFromLines } from '../../../core/protocol';
import { NodeSocket } from '../../../core/__tests__/nodeSocket';
import { OJ } from '../../../core/__tests__/ojBinary';
import { runAskTool } from '../runTool';
import { _forgetWritesForTests, WRITE_OFF_DESKTOP, WRITE_OVER_LINK, WRITTEN } from '../writeNode';
import { useCoreRemote } from '../../../core/coreRemoteStore';
import { useDevices } from '../../../midi/deviceStore';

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
    let unfollow = () => {};

    const patchNow = () => docFromLines(readFileSync(patchFile, 'utf8').split('\n'));
    const songFile = () => (existsSync(`${patchFile}.song`) ? docFromLines(readFileSync(`${patchFile}.song`, 'utf8').split('\n')) : null);
    const tool = (name: string, args: unknown = {}) => runAskTool(name, args, { label: 'Ask' });
    const edit = (...lines: string[]) => tool('edit', { lines: lines.join('\n') });
    /** What an answer read, after its first line. */
    const read = (answer: { text: string }) => JSON.parse(answer.text.slice(answer.text.indexOf('\n') + 1)) as Record<string, unknown>;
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
        useArrangementStore.getState().setArrangement(null);
        dir = mkdtempSync(join(tmpdir(), 'oj-agent-'));
        patchFile = join(dir, 'set.oj');
        writeFileSync(patchFile, `${START.join('\n')}\n`);
        engine = spawn(OJ!, ['serve', patchFile, '--ws', '127.0.0.1:0', '--device', 'null', '--latency', '40', '--muted'], { cwd: dir, stdio: 'ignore', env: { ...process.env, OJ_ADDONS: join(dir, 'addons') } });
        const [url, word] = await until('the door', () => {
            const text = existsSync(`${patchFile}.ws`) ? readFileSync(`${patchFile}.ws`, 'utf8').trim() : '';
            return text.includes(' ') ? (text.split(/\s+/) as [string, string]) : undefined;
        });
        page = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        binding = attachCoreGraph(page);
        unfollow = attachCoreTransport(page);
        await page.connect();
        await binding.idle();
    }, 90_000);

    beforeEach(() => {
        _forgetWritesForTests();
        history().clear();
        // Each test has the plain names, as if no other had used them before it.
        keepFree(new Set());
    });

    afterAll(async () => {
        if (page?.status === 'live') await page.request('stop');
        page?.close();
        unfollow();
        binding?.detach();
        engine?.kill();
        await wait(200);
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('lists the add-ons, and adds and takes out one, which is no step of undo', async () => {
        expect((await tool('addons')).text).toMatch(/^effects \(not there\): .*audio\.reverb/m);
        expect(await tool('addons', { add: 'effects' })).toEqual({ ok: true, text: 'Effects is in.' });
        expect((await tool('addons', { add: 'effects' })).text).toBe('It is so already.');
        expect((await tool('addons')).text).toMatch(/^effects \(there\)/m);
        expect((await tool('addons', { remove: 'effects' })).ok).toBe(true);
        expect((await tool('addons', { remove: 'core' })).ok).toBe(false);
        // An id is looked up, never sent on: `always on` is the person's to say.
        for (const id of ['nothing', 'effects\naddon always on']) expect((await tool('addons', { add: id })).text).toMatch(/^There is no add-on/);
        expect(readFileSync(join(dir, 'addons'), 'utf8')).not.toContain('always');
        expect(history().entries).toHaveLength(0);
    });

    it('gives the patch and the kinds as lines, the kinds narrowed by a word', async () => {
        const patch = await tool('look', { what: 'patch' });
        expect(patch.text).toContain('wire osc.audio -> out.audio');
        const kinds = await tool('look', { what: 'kinds', of: 'lowpass' });
        expect(kinds.text).toMatch(/^audio\.lowpass \(audio~, cutoff=/m);
        expect(kinds.text).not.toContain('audio.saw ');
    });

    it('makes an edit whole, as one step of the person\'s undo, and shows it on the canvas', async () => {
        const { useGraphStore } = await import('../../../store/graphStore');
        const made = await edit('node lp audio.lowpass cutoff=700', 'wire osc.audio -> lp.audio', 'wire lp.audio -> out.audio', 'set osc.freq 330');
        expect(made).toMatchObject({ ok: true, text: 'Done. osc.audio no longer goes straight to out.audio, only through what you put there. To hear it as it is too: wire osc.audio -> out.audio.', changed: true });
        expect(patchNow().nodes.get('lp')?.sets.get('cutoff')).toBe('700');
        expect(patchNow().wires.get('out.audio')).toBe('lp.audio');
        expect(history().entries.map((e) => e.label)).toEqual(['Ask']);
        await binding.idle();
        expect(useGraphStore.getState().nodes.has('lp')).toBe(true);
        history().undo();
        await until('the edit taken back', () => !patchNow().nodes.has('lp') && patchNow().wires.get('out.audio') === 'osc.audio' && patchNow().nodes.get('osc')?.sets.get('freq') === '220');
        history().redo();
        await until('the edit put again', () => patchNow().nodes.get('lp')?.sets.get('cutoff') === '700');
        history().undo();
        await until('the edit taken back again', () => !patchNow().nodes.has('lp'));
        await binding.idle();
    }, 30_000);

    it('puts the dry sound back beside its echo with the line it gave, and says no more then', async () => {
        const made = await edit('node send audio.gain', 'node echo audio.delay', 'wire osc.audio -> send.audio', 'wire send.audio -> echo.audio', 'wire echo.audio -> out.audio');
        const line = /To hear it as it is too: (wire .+)\.$/.exec(made.text)?.[1];
        expect(line).toBe('wire osc.audio -> out.audio');
        expect(await edit(line!)).toMatchObject({ ok: true, text: 'Done.' });
        await binding.idle();
        const patch = (await tool('look', { what: 'patch' })).text;
        for (const wire of ['wire osc.audio -> out.audio', 'wire echo.audio -> out.audio']) expect(patch).toContain(wire);
        history().undo();
        history().undo();
        await until('both taken back', () => !patchNow().nodes.has('echo') && patchNow().wires.get('out.audio') === 'osc.audio');
        await binding.idle();
    });

    it('changes nothing when a line cannot be done or the engine refuses the whole, and says why', async () => {
        const wrong = await edit('node x1 audio.saw', 'wire x1.audio -> out.nope');
        expect(wrong.ok).toBe(false);
        expect(wrong.text).toMatch(/^Nothing was changed: .*nope/);
        // A loop of sound: only the compiler can tell.
        const loop = await edit('node a audio.lowpass', 'node b audio.lowpass', 'wire a.audio -> b.audio', 'wire b.audio -> a.audio');
        expect(loop.ok).toBe(false);
        expect(loop.text).toMatch(/^Nothing was changed: .+/);
        await binding.idle();
        expect([...patchNow().nodes.keys()].sort()).toEqual(['clock', 'osc', 'out']);
        expect(history().entries).toHaveLength(0);
    });

    it('shares one history with the person, in the order things were done', async () => {
        const { useGraphStore } = await import('../../../store/graphStore');
        useGraphStore.getState().updateNodeData('osc', { freq: 440 });
        await binding.idle();
        await edit('set osc.level 0.25');
        expect(history().entries.map((e) => e.label)).toEqual(['Set value', 'Ask']);
        history().undo();
        await until('the agent\'s value taken back', () => patchNow().nodes.get('osc')?.sets.get('level') === '0.5');
        expect(patchNow().nodes.get('osc')?.sets.get('freq')).toBe('440');
        history().undo();
        await until('the person\'s value taken back', () => patchNow().nodes.get('osc')?.sets.get('freq') === '220');
    }, 30_000);

    it('takes back with one undo what several calls of one ask did, but nothing the person did between', async () => {
        const { useGraphStore } = await import('../../../store/graphStore');
        const place = { label: 'brighter' };
        const call = (line: string) => runAskTool('edit', { lines: line }, place);
        await edit('set osc.level 0.4');
        await call('set osc.freq 330');
        useGraphStore.getState().updateNodeData('osc', { level: 0.3 });
        await binding.idle();
        await call('set osc.freq 440');
        await call('set clock.bpm 120');
        const now = () => [['osc', 'freq'], ['osc', 'level'], ['clock', 'bpm']].map(([id, input]) => patchNow().nodes.get(id!)?.sets.get(input!)).join(' ');
        expect(now()).toBe('440 0.3 120');
        const all = history().cursor;
        history().undo();
        await until('the last two calls', () => now() === '330 0.3 100');
        await binding.idle();
        expect(history().cursor).toBe(all - 2);
        history().redo();
        await until('both again', () => now() === '440 0.3 120');
        await binding.idle();
        expect(history().cursor).toBe(all);
        for (let n = 0; n < 4; n++) history().undo();
        await until('all of it', () => now() === '220 0.5 100');
        await binding.idle();
        expect(history().cursor).toBe(0);
    }, 30_000);

    it('takes back what a command did that it took from the search, and not what the person did before', async () => {
        const { useGraphStore } = await import('../../../store/graphStore');
        await edit('node lp audio.lowpass', 'wire osc.audio -> lp.audio', 'wire lp.audio -> out.audio');
        history().clear();
        useGraphStore.getState().updateNodeData('osc', { level: 0.3 });
        useGraphStore.getState().selectNodes(['osc', 'lp']);
        expect(await runAskTool('find', { words: 'group selection', take: 'node.group.core' }, { label: 'one of them' })).toMatchObject({ ok: true });
        expect(patchNow().nodes.has('lp')).toBe(false);
        expect(await runAskTool('edit', { lines: 'undo' }, { label: 'one of them' })).toMatchObject({ ok: true });
        expect([...patchNow().nodes.keys()].sort()).toEqual(['clock', 'lp', 'osc', 'out']);
        expect(patchNow().nodes.get('osc')?.sets.get('level')).toBe('0.3');
        expect(await runAskTool('edit', { lines: 'undo' }, { label: 'one of them' })).toMatchObject({ ok: false });
        await edit('del lp', 'wire osc.audio -> out.audio');
    }, 30_000);

    it('puts nodes together into one, works inside it, gives it a port, and takes it apart', async () => {
        await edit('node lp audio.lowpass cutoff=700', 'wire osc.audio -> lp.audio', 'wire lp.audio -> out.audio');
        history().clear();
        expect(await edit('group tone osc lp', 'name tone Warm tone')).toMatchObject({ ok: true, text: 'Done.', touched: ['tone'] });
        await binding.idle();
        expect([...patchNow().nodes.keys()].sort()).toEqual(['clock', 'out', 'tone']);
        expect(patchNow().wires.get('out.audio')).toBe('tone.audio');
        expect(useGraphStore.getState().nodes.get('tone')?.data.displayName).toBe('Warm tone');
        expect(history().entries).toHaveLength(1);
        await until('the inside read', () => useGraphStore.getState().nodes.has('tone/lp') || undefined);
        expect((await tool('look', { what: 'patch' })).text).toMatch(/# inside tone\n(?:.*\n)*node tone\/lp audio\.lowpass cutoff=700\n(?:.*\n)*wire tone\/osc\.audio -> tone\/lp\.audio\nwire tone\/lp\.audio -> tone\/:outputs\.audio/);

        // A port made inside is wired outside in the same edit, and it is one step of undo.
        const made = await edit(
            'node tone/echo audio.delay time=0.2', 'wire tone/lp.audio -> tone/echo.audio', 'wire tone/echo.audio -> tone/:outputs.audio', 'set tone/osc.freq 110',
            'wire tone/:inputs.dark -> tone/lp.cutoff', 'node wob ctl.lfo rate=2', 'wire wob.value -> tone.dark',
        );
        expect(made).toMatchObject({ ok: true, text: 'Done.' });
        expect(made.touched).toEqual(expect.arrayContaining(['tone/echo', 'tone/lp', 'tone/osc', 'wob', 'tone']));
        await binding.idle();
        expect(history().entries).toHaveLength(2);
        expect(wiresInto(patchNow(), 'tone.dark').map(({ from }) => from)).toEqual(['wob.value']);
        await until('the inside read again', () => useGraphStore.getState().nodes.has('tone/echo') || undefined);
        const now = (await tool('look', { what: 'patch' })).text;
        for (const line of ['node tone/osc audio.sine freq=110', 'wire tone/echo.audio -> tone/:outputs.audio', 'wire tone/:inputs.dark -> tone/lp.cutoff']) expect(now).toContain(line);
        expect(await edit('set tone/lp.cutoff 300')).toMatchObject({ ok: false, text: expect.stringContaining('set tone.dark') });
        expect(await tool('look', { what: 'node', of: 'tone/echo' })).toMatchObject({ ok: true, text: expect.stringContaining('tone/lp.audio') });

        // Letting go of the port lets go of what is wired to it.
        expect(await edit('del tone/lp', 'wire tone/osc.audio -> tone/echo.audio')).toMatchObject({ ok: true });
        await binding.idle();
        expect(patchNow().wires.has('tone.dark')).toBe(false);
        expect((await edit('node tone/lost audio.sine')).text).toContain('reaches no output of its group: tone/lost');
        expect(await edit('wire wob.value -> tone/osc.freq')).toMatchObject({ ok: false, text: expect.stringContaining('tone/:inputs.<port>') });
        expect(await edit('node nope/x audio.sine')).toMatchObject({ ok: false, text: expect.stringContaining('there is no group nope') });

        // What comes out has its own name, or the group's before it where that one is taken: the planner reckons as the engine does.
        expect(await edit('node osc audio.saw')).toMatchObject({ ok: true });
        await binding.idle();
        const apart = await edit('ungroup tone');
        expect(apart).toMatchObject({ ok: true, touched: expect.arrayContaining(['echo', 'tone_osc']) });
        await binding.idle();
        for (const id of apart.touched ?? []) expect(patchNow().nodes.has(id), id).toBe(true);
        expect(patchNow().wires.get('echo.audio')).toBe('tone_osc.audio');
        for (let steps = history().entries.length; steps > 0; steps--) {
            history().undo();
            await binding.idle();
        }
        await until('all of it taken back', () => patchNow().nodes.get('osc')?.sets.get('freq') === '220' && !patchNow().nodes.has('tone'));
        await edit('del lp', 'wire osc.audio -> out.audio');
    }, 60_000);

    it('makes a group with a port and a node of its own in one edit and one step of undo, as the engine names them', async () => {
        expect(await edit('node lp audio.lowpass cutoff=700', 'node hp audio.gain', 'wire osc.audio -> lp.audio', 'wire lp.audio -> hp.audio', 'wire hp.audio -> out.audio')).toMatchObject({ ok: true });
        await binding.idle();
        history().clear();
        const made = await edit(
            'group tone lp hp', 'name tone Warm tone', 'node tone/echo audio.delay time=0.2', 'wire tone/hp.audio -> tone/echo.audio', 'wire tone/echo.audio -> tone/:outputs.wet',
            'wire tone/:inputs.dark -> tone/lp.cutoff', 'node wob ctl.lfo rate=2', 'wire wob.value -> tone.dark', 'wire tone.wet -> out.audio',
        );
        expect(made).toMatchObject({ ok: true, text: 'Done.', touched: expect.arrayContaining(['tone', 'tone/echo', 'wob']) });
        await binding.idle();
        expect(history().entries).toHaveLength(1);
        expect(patchNow().wires.get('tone.audio')).toBe('osc.audio');
        expect(wiresInto(patchNow(), 'tone.dark').map(({ from }) => from)).toEqual(['wob.value']);
        expect(wiresInto(patchNow(), 'out.audio').map(({ from }) => from).sort()).toEqual(['tone.audio', 'tone.wet']);
        await until('the inside read', () => useGraphStore.getState().nodes.has('tone/echo') || undefined);
        const [echo, hp] = ['tone/echo', 'tone/hp'].map((id) => useGraphStore.getState().nodes.get(id)!.position);
        expect(echo).not.toEqual(hp);
        history().undo();
        await binding.idle();
        expect(patchNow().nodes.has('tone')).toBe(false);
        expect(patchNow().wires.get('out.audio')).toBe('hp.audio');
        await edit('del lp', 'del hp', 'wire osc.audio -> out.audio');
    }, 60_000);

    it('gives a group one input for one cable into many nodes, as the engine does, and lets an input be renamed with its cable', async () => {
        const pads = [1, 2, 3].flatMap((n) => [`node pad${n} note.range low=${58 + n} high=${58 + n}`, `node chop${n} audio.poly`, `wire keys.notes -> pad${n}.notes`, `wire pad${n}.notes -> chop${n}.notes`, `wire wide.value -> chop${n}.level`, `wire chop${n}.audio -> out.audio`]);
        expect(await edit('node keys keys.in', 'node wide ctl.scale', ...pads)).toMatchObject({ ok: true });
        await binding.idle();
        history().clear();
        expect(await edit('group chops pad1 pad2 pad3 chop1 chop2 chop3', 'wire chops/:inputs.hits -> chops/pad3.notes')).toMatchObject({ ok: true, text: 'Done.' });
        await binding.idle();
        const kind = () => binding.model().kinds.get(patchNow().nodes.get('chops')!.kind)!;
        expect(kind().in.map(({ name, inside }) => [name, inside])).toEqual([['level', ['chop1.level', 'chop2.level', 'chop3.level']], ['notes', ['pad1.notes', 'pad2.notes']], ['hits', ['pad3.notes']]]);
        expect(['level', 'notes', 'hits'].map((name) => patchNow().wires.get(`chops.${name}`))).toEqual(['wide.value', 'keys.notes', 'keys.notes']);
        expect(history().entries).toHaveLength(1);
        history().undo();
        await binding.idle();
        expect(patchNow().wires.get('pad3.notes')).toBe('keys.notes');
        await edit(...[1, 2, 3].flatMap((n) => [`del pad${n}`, `del chop${n}`]), 'del keys', 'del wide');
    }, 60_000);

    it('says how a node is wired and how loud it is', async () => {
        await given(['node wob ctl.lfo rate=3']);
        // The meters say what the last thirtieth of a second held: read until the sine is heard.
        const end = Date.now() + 10_000;
        let out = await tool('look', { what: 'node', of: 'out' });
        while (!(Number(read(out).peak) > 0.01) && Date.now() < end) {
            await wait(100);
            out = await tool('look', { what: 'node', of: 'out' });
        }
        expect(read(out).peak).toBeGreaterThan(0.01);
        // This engine plays into a sound card that is held.
        expect(out.text).toContain('The sound is stopped');
        const osc = await tool('look', { what: 'node', of: 'osc' });
        expect(osc.text).toContain('(at out, the audio.out it reaches)');
        expect(read(osc)).toMatchObject({ kind: 'audio.sine', wiredOut: ['audio -> out.audio'], failed: false });
        // Everything at one look.
        const mix = await tool('look', { what: 'mix' });
        expect(mix.text).toMatch(/\nout -\d+\.\d, peak -\d+\.\d \(all that comes out there\)\nWhat goes into it, the loudest first:\nosc -\d+\.\d, peak -\d+\.\d/);
        expect(await tool('look', { what: 'node', of: 'nobody' })).toMatchObject({ ok: false, text: 'There is no node nobody.' });
        const sound = await tool('look', { what: 'sound' });
        expect(read(sound)).toMatchObject({ filesInUse: true, missingBlobs: [], audio: expect.stringContaining('device="null"') });
    }, 30_000);

    it('reads the device the engine plays on, moves its rate, and leaves the microphone and the latency to the person', async () => {
        const all = (await tool('settings')).text;
        expect(all).toMatch(/^output = null /m);
        expect(all).toContain('The latency is 40 ms');
        const moved = await tool('settings', { name: 'rate', to: '44100' });
        expect(moved).toMatchObject({ ok: true, text: expect.stringMatching(/^rate is 44100 now \(it was 48000\).*not in the undo history/) });
        expect(await tool('settings', { name: 'input', to: 'default' })).toMatchObject({ ok: false, text: expect.stringContaining('opening a sound input is the person\'s own choice') });
        expect(history().entries).toHaveLength(0);
        expect((await tool('settings', { name: 'rate', to: '48000' })).ok).toBe(true);
    });

    it('adds a second sound to an output, and the person pulls one cable out and puts it back in one step each', async () => {
        await given(['node osc audio.sine freq=220 level=0.5', 'node out audio.out', 'wire osc.audio -> out.audio']);
        const into = () => [...useGraphStore.getState().connections.values()].filter((wire) => wire.targetNodeId === 'out' && wire.targetPortId === 'audio');
        const heard = () => into().map((wire) => wire.sourceNodeId).sort().join(' ');
        const before = [...patchNow().nodes.keys()].sort();
        expect((await edit('node fifth audio.sine freq=330 level=0.3', 'wire fifth.audio -> out.audio'))).toMatchObject({ ok: true, touched: ['fifth', 'out'] });
        await until('two cables', () => heard() === 'fifth osc');
        expect(useGraphStore.getState().nodes.has('mix')).toBe(false);
        expect((await tool('look', { what: 'patch' })).text).toMatch(/wire osc\.audio -> out\.audio\n(.*\n)*wire fifth\.audio -> out\.audio/);

        useGraphStore.getState().removeConnection(into().find((wire) => wire.sourceNodeId === 'osc')!.id);
        await until('one cable', () => heard() === 'fifth');
        expect(patchNow().wires.get('out.audio')).toBe('fifth.audio');
        expect([...patchNow().nodes.keys()].sort()).toEqual([...before, 'fifth'].sort());
        history().undo();
        await until('both again', () => heard() === 'fifth osc');

        // What is in the socket already is not added a second time, and is no step.
        useGraphStore.getState().addConnection('osc', 'audio', 'out', 'audio');
        await binding.idle();
        expect(heard()).toBe('fifth osc');
        history().undo();
        await until('the edit taken back', () => heard() === 'osc');
        expect([...patchNow().nodes.keys()].sort()).toEqual(before);
    }, 30_000);

    it('plays and pauses as asked, however often it is asked', async () => {
        const state = () => useCoreTransport.getState().status?.state;
        for (const [what, says, is] of [['play', 'Playing.', 'playing'], ['play', 'Playing.', 'playing'], ['pause', 'Paused.', 'paused'], ['pause', 'Paused.', 'paused']] as const) {
            expect(await tool('transport', { do: what })).toEqual({ ok: true, text: says });
            await until(`the transport ${is}`, () => state() === is);
        }
        expect((await tool('transport', { do: 'seek', at: '1.1' })).ok).toBe(true);
    });

    it('keeps a wire that is asked for after a change of kind', async () => {
        await given(['node turn audio.lowpass', 'wire osc.audio -> turn.audio']);
        const changed = await edit('kind turn ctl.lfo', 'kind turn audio.lowpass', 'wire osc.audio -> turn.audio');
        expect(changed.ok).toBe(true);
        expect(patchNow().wires.get('turn.audio')).toBe('osc.audio');
        await given(['del turn']);
    });

    it('asks the engine to export, and passes on why there is nothing to render', async () => {
        const exported = await tool('export_song', { format: 'wav', bitDepth: '16' });
        expect(exported.ok).toBe(false);
        expect(exported.text).toMatch(/^export_song: .*(song|clip|transport)/);
    });

    it('edits the song beside the patch through the timeline, one step of undo, and reads it back', async () => {
        const empty = await tool('read_song');
        expect(empty.text).toBe('No song is open on the timeline yet.');
        // The person's own edit before it stays in the history: starting the song does not clear it.
        await edit('set osc.level 0.4');
        expect(history().entries.map((e) => e.label)).toEqual(['Ask']);
        // What cannot be done is refused before anything changes.
        const envelope = await tool('edit_song', { verbs: [{ kind: 'compound', verbs: [{ kind: 'setClipEnvelope', clipId: 'x', envelope: [] }] }] });
        expect(envelope.ok).toBe(false);
        expect(useArrangementStore.getState().arrangement).toBeNull();
        const edited = await tool('edit_song', { verbs: [{ kind: 'addTrack', track: { name: 'Bass', clips: [] } }] });
        expect(edited.ok).toBe(true);
        expect(history().entries.map((e) => e.label)).toEqual(['Ask', 'Edit the song']);
        const song = await until('the track in the song file', () => {
            const s = songFile();
            return s && [...s.nodes.values()].some((n) => n.kind === 'track' && n.sets.get('name') === '"Bass"') ? s : undefined;
        });
        expect([...song.nodes.values()].find((n) => n.kind === 'song')).toBeDefined();
        // The song started at the transport's tempo: the transport was not moved.
        expect(patchNow().nodes.get('clock')?.sets.get('bpm')).toBe('100');
        const told = await tool('read_song');
        expect(told.text).toContain('Bass');
        expect(told.text).toContain(':output:gain');
        // Automation is on the core: a lane of the track's gain lands in the song as an automation node, and one undo takes it back.
        const bass = useArrangementStore.getState().arrangement!.tracks.find((t) => t.name === 'Bass')!;
        const lane = { id: 'bass_gain', ref: `${bass.ref}:output:gain`, param: 0, state: 'Play', interp: 'Linear', points: [{ tick: 0, value: -12 }, { tick: 960, value: 0 }] };
        const laned = await tool('edit_song', { verbs: [{ kind: 'addAutomationLane', trackId: bass.id, index: 0, lane }] });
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

    it('puts an instrument and the music it plays in with one edit, and tells it in the lines that wrote it', async () => {
        const beat = ['track beat -> drums', 'notes beat 1 x2 kick+hat:0.5 hat snare+hat hat kick+hat hat snare+hat openhat', 'loop 1 2'];
        const nowhere = await edit('node drums audio.drums', 'track beat -> drum', 'notes beat 1 kick');
        expect(nowhere).toMatchObject({ ok: false, text: 'Nothing was changed: there is no node drum for a track to play' });
        await binding.idle();
        expect(patchNow().nodes.has('drums')).toBe(false);

        const made = await edit('node drums audio.drums', 'node box audio.out', 'wire drums.audio -> box.audio', ...beat);
        expect(made).toMatchObject({ ok: true, changed: true, touched: ['drums', 'box'] });
        // The track plays the drums themselves, with no voice of its own beside them.
        await until('the track in the patch', () => patchNow().wires.get('drums.notes') === 'beat.notes');
        expect([...patchNow().nodes.values()].filter((n) => n.kind === 'audio.voice')).toHaveLength(0);
        expect(patchNow().wires.has('beat.input')).toBe(false);
        await until('the notes in the song file', () => [...(songFile()?.nodes.values() ?? [])].some((n) => n.kind === 'track'));

        const told = (await tool('look', { what: 'patch' })).text.split('\n');
        expect(told).toEqual(expect.arrayContaining(['node drums audio.drums', 'wire drums.audio -> box.audio', 'track beat -> drums', 'loop 1 2']));
        expect(told.filter((line) => /^node (beat|.*(pan|gain))/.test(line))).toEqual([]);
        expect(told).toContain('notes beat 1 x2 kick:0.5 -:1.5 kick:0.5 -:1.5');

        // A track asked for by the name of what it plays gets another name; a wire to that node still goes there.
        const same = await edit('node light colour.hsv', 'track drums -> drums', 'track more -> drums', 'notes more 1 kick', 'wire more.notes -> light.hue', 'set light.hue');
        expect(same).toMatchObject({ ok: false, text: 'Nothing was changed: this is not an op: set light.hue' });
        await binding.idle();
        expect(patchNow().nodes.has('light')).toBe(false);

        // An effect goes between the drums and the speaker the agent sees, whatever is backstage there.
        expect((await edit('node dirt audio.distortion', 'wire drums.audio -> dirt.audio', 'wire dirt.audio -> box.audio')).ok).toBe(true);
        expect((await tool('look', { what: 'patch' })).text).toContain('wire drums.audio -> dirt.audio');
        // The one track and what it plays go with two lines.
        expect((await edit('del beat', 'del drums', 'del dirt', 'del box')).ok).toBe(true);
        await until('the track gone', () => !patchNow().nodes.has('beat'));
        expect((await tool('look', { what: 'patch' })).text).not.toMatch(/beat|drums/);
        await binding.idle();
    }, 30_000);

    it('makes an instrument of several nodes one card and the music it plays in one edit, and lets the song move it and what is beside it', async () => {
        const made = await edit(
            'node saw audio.poly', 'node squelch audio.lowpass cutoff=300', 'node glue audio.limiter', 'node box audio.out', 'node light colour.hsv', 'node glow picture.fill',
            'wire saw.audio -> squelch.audio', 'wire squelch.audio -> glue.audio', 'wire glue.audio -> box.audio',
            'group acid saw squelch', 'wire acid/:inputs.notes -> acid/saw.notes', 'wire acid/:inputs.dark -> acid/squelch.cutoff',
            'track line -> acid', 'notes line 1 A1:0.5 C2 E2 A2', 'wire line.notes -> light.hue', 'wire light.colour -> glow.colour', 'automate glue.ceiling 1=0.2 2=0.9  # comes up', 'automate acid.dark 1=200 2=2000',
        );
        expect(made).toMatchObject({ ok: true, changed: true });
        await until('the track in the patch', () => patchNow().wires.get('acid.notes') === 'line.notes');
        // The track is a node only once the music is in, and its wires come after it.
        expect([...patchNow().wires].some(([to, from]) => from === 'line.notes' && to !== 'acid.notes')).toBe(true);
        await until('the lane in the song file', () => [...(songFile()?.nodes.values() ?? [])].some((n) => n.kind === 'automation' && n.sets.get('target') === '"glue.ceiling"'));
        expect((await tool('look', { what: 'patch' })).text).toContain('automate glue.ceiling 1=0.2 2=0.9');
        // An input of the card it made moves too; what is inside it only by such an input.
        expect((await tool('look', { what: 'patch' })).text).toContain('automate acid.dark 1=200 2=2000');
        expect(await edit('automate acid/squelch.cutoff 1=200 2=2000')).toMatchObject({ ok: false, text: expect.stringContaining('give the group an input that leads there') });
        expect((await edit('del line', 'del acid', 'del glue', 'del box', 'del light', 'del glow')).ok).toBe(true);
        await until('the track gone', () => !patchNow().nodes.has('line'));
        await binding.idle();
    }, 30_000);

    it('says nothing is unheard that a tuner listens to, and what the tuner reads', async () => {
        const tuned = await edit('node guitar audio.sine freq=110', 'node tuner audio.tuner', 'wire guitar.audio -> tuner.audio');
        expect(tuned).toMatchObject({ ok: true, text: 'Done.' });
        expect((await edit('node loose audio.sine')).text).toContain('Not heard, since it reaches no audio.out: loose');
        const cued = await edit('node next audio.sine', 'node soft audio.gain', 'node ears audio.cue', 'wire next.audio -> soft.audio', 'wire soft.audio -> ears.audio');
        expect(cued.text).toContain('Heard in the headphones only, not in the room: next, soft.');
        expect(cued.text).not.toContain('Not heard');
        expect((await tool('look', { what: 'node', of: 'tuner' })).text).toMatch(/^tuner makes no sound, it reads key \S+, cents \S+\./);
    });

    it('presses a button of a card, and says what the card reads after it', async () => {
        await edit('node hum audio.sine freq=110', 'node pedal audio.looper', 'wire hum.audio -> pedal.audio');
        expect((await edit('set pedal.record 1')).text).toContain('`transport` with do "press"');
        expect(await tool('transport', { do: 'press', input: 'pedal.record' })).toMatchObject({ ok: true, text: expect.stringMatching(/^Pressed pedal\.record\. pedal reads state [12],/) });
        expect((await tool('look', { what: 'node', of: 'pedal' })).text).toMatch(/"reads":\{"state":"[12]"/);
        expect((await tool('transport', { do: 'press', input: 'pedal.wet' })).text).toMatch(/^press: wet is no button of pedal, which has press, record/);
        expect((await tool('transport', { do: 'press', input: 'nobody.record' })).text).toBe('press: there is no node nobody.');
        await edit('del pedal', 'del hum');
    });

    it('wires what a new track of any name gives, in the order it was asked', async () => {
        const start = ['node kit audio.drums', 'node box audio.out', 'node light colour.hsv', 'wire kit.audio -> box.audio', 'track kick_line -> kit', 'notes kick_line 1 kick'];
        const both = await edit(...start, 'wire kick_line.notes -> light.hue', 'automate light.hue 1=0 2=1');
        expect(both).toMatchObject({ ok: false, text: expect.stringContaining('light.hue has a wire in this edit') });
        expect(patchNow().nodes.has('kit')).toBe(false);

        const made = await edit(...start, 'wire kick_line.notes -> light.hue', 'wire kick_line.notes -> light.value', 'unwire light.value');
        expect(made).toMatchObject({ ok: true, changed: true });
        await until('the wire from the track', () => patchNow().wires.has('light.hue'));
        expect([...patchNow().wires.values()]).toContain('kick-line.notes');
        expect(wiresInto(patchNow(), 'light.value')).toEqual([]);
        expect((await edit('del kick-line', 'del kit', 'del box', 'del light')).ok).toBe(true);
        await until('the track gone', () => !patchNow().nodes.has('kick-line'));
        await binding.idle();
    }, 30_000);

    it('puts tracks in one room, says so in the line that did it, and lets the song throw in more', async () => {
        const start = ['node kit audio.drums', 'node pluck audio.pluck', 'node box audio.out', 'wire kit.audio -> box.audio', 'wire pluck.audio -> box.audio', 'track beat -> kit', 'notes beat 1 kick', 'track riff -> pluck', 'notes riff 1 C3'];
        expect(await edit(...start, 'share room audio.reverb size=0.7 <- beat=0.1 riff=0.3', 'automate room.riff 1=0.1 2=0.6')).toMatchObject({ ok: true, changed: true });
        await until('the effect', () => patchNow().nodes.get('room')?.kind === 'audio.reverb');
        expect(patchNow().nodes.get('room')!.sets).toEqual(new Map([['mix', '1'], ['size', '0.7']]));
        expect(useArrangementStore.getState().arrangement!.tracks.at(-1)).toMatchObject({ name: 'Room', shared: true });
        const told = async () => (await tool('look', { what: 'patch' })).text.split('\n').filter((line) => /^(share|automate) /.test(line));
        expect(await told()).toEqual(['share room <- beat=0.1 riff=0.3', 'automate room.riff 1=0.1 2=0.6']);

        // All of that is one thing they asked for, so one undo takes it back, and one redo brings it.
        const was = history().cursor;
        expect(was).toBeGreaterThan(1);
        history().undo();
        await until('all of it taken back', () => ['room', 'beat', 'riff', 'kit'].every((id) => !patchNow().nodes.has(id)) && ![...patchNow().nodes.keys()].some((id) => id.endsWith('-send')));
        expect(history().cursor).toBe(0);
        history().redo();
        await until('all of it again', () => patchNow().nodes.has('beat-send') && patchNow().nodes.has('riff-send'));
        await songEditsSent();
        await binding.idle();
        expect(history().cursor).toBe(was);
        expect(await told()).toEqual(['share room <- beat=0.1 riff=0.3', 'automate room.riff 1=0.1 2=0.6']);

        // More of the beat, and the effect itself, each by the same name.
        expect(await edit('share room <- beat=0.4', 'set room.size 0.9', 'set room.gain -3')).toMatchObject({ ok: true });
        await until('more of the beat', () => patchNow().nodes.get('beat-send')?.sets.get('amount') === '0.4');
        expect(patchNow().nodes.get('room')!.sets.get('size')).toBe('0.9');
        expect(await edit('share dub audio.delay time=99 <- beat=0.4')).toMatchObject({ ok: false, text: expect.stringContaining('audio.delay.time goes from') });

        expect((await edit('del room')).ok).toBe(true);
        await until('the effect gone', () => !patchNow().nodes.has('room') && ![...patchNow().nodes.keys()].some((id) => id.endsWith('-send')));
        expect((await edit('del beat', 'del riff', 'del kit', 'del pluck', 'del box')).ok).toBe(true);
        await until('the tracks gone', () => !patchNow().nodes.has('beat'));
        await binding.idle();
    }, 30_000);

    it('loops from the first edit, on the transport that edit brings, and again on a new one', async () => {
        const clocks = () => [...patchNow().nodes].filter(([, node]) => node.kind === 'ctl.transport').map(([id]) => id);
        const loopOf = (id: string) => ['loop', 'loop_from', 'loop_to'].map((port) => patchNow().nodes.get(id)?.sets.get(port)).join(' ');
        for (const round of [1, 2]) {
            await binding.applyEdit(() => clocks().map((id) => `del ${id}`), 'No clock', { record: false });
            await until('no transport', () => !clocks().length);
            expect((await edit(`node kit${round} audio.drums`, `node amp${round} audio.out`, `wire kit${round}.audio -> amp${round}.audio`, `track groove${round} -> kit${round}`, `notes groove${round} 1 kick`, 'loop 1 2')).ok).toBe(true);
            const [clock] = await until('a transport', () => clocks().length === 1 && clocks());
            await until(`the loop of round ${round}`, () => loopOf(clock!) === '1 0 8', 3000);
            expect((await edit(`del groove${round}`, `del kit${round}`, `del amp${round}`)).ok).toBe(true);
        }
        await binding.applyEdit(() => [...clocks().map((id) => `del ${id}`), 'node clock ctl.transport bpm=100 autoplay=0'], 'The clock', { record: false });
        history().clear();
    }, 30_000);

    it('switches a keyboard on that came with the same edit, and off again', async () => {
        const made = await edit('node lead_keys keys.in', 'node pluck audio.pluck', 'wire lead_keys.notes -> pluck.notes', 'keys on lead_keys');
        expect(made).toMatchObject({ ok: true });
        expect(modeNode()).toBe('lead_keys');
        expect((await edit('keys off')).ok).toBe(true);
        expect(modeNode()).toBeNull();
        expect((await edit('del lead_keys', 'del pluck')).ok).toBe(true);
        await binding.idle();
    });

    it('records what is played on an instrument, and leaves nothing on the canvas once the track goes', async () => {
        expect((await edit('click on')).text).toContain('the click needs a song');
        const made = await edit('node rec_keys keys.in', 'node pluck audio.pluck', 'node box audio.out', 'wire rec_keys.notes -> pluck.notes', 'wire pluck.audio -> box.audio', 'track take -> pluck', 'click on', 'record take');
        expect(made).toMatchObject({ ok: true, changed: true });
        expect(useArrangementStore.getState()).toMatchObject({ isRecording: true, clickEnabled: true, armedTrackIds: ['take'] });
        await until('the armed track in the patch', () => patchNow().nodes.get('take')?.sets.get('arm') === '1');
        expect((await edit('stop', 'click off')).ok).toBe(true);
        await until('the recording stopped', () => !useArrangementStore.getState().isRecording);
        expect((await edit('del take', 'del rec_keys', 'del pluck', 'del box')).ok).toBe(true);
        await until('the track gone', () => !patchNow().nodes.has('take'));
        await binding.idle();
    }, 30_000);

    it('draws a device, joins its controls as one step of undo, and reads back what each turns', async () => {
        useDevices.setState({ library: [], here: ['Box One MIDI 1'], learned: { 'box one midi 1': [['knob', '', '74']] }, drawn: {} });
        expect((await tool('devices')).text).toMatch(/not on the canvas.*Box One/);
        await edit('node box midi.in name="Box One MIDI 1"');
        const draw = { name: 'Box One', height: 40, controls: 'knob 74 1 1 9 13 Cutoff\nfader 7 12 1 9 30' };
        expect(await tool('devices', { device: 'box', draw })).toMatchObject({ ok: true, text: 'Drawn.' });
        const steps = history().entries.length;
        expect(await tool('devices', { device: 'box', join: [{ control: 'Cutoff', to: 'osc.freq' }, { control: '7', to: 'osc.level' }] })).toMatchObject({ ok: true, touched: ['box', 'osc', 'osc'] });
        expect(history().entries).toHaveLength(steps + 1);
        expect((await tool('devices')).text).toMatch(/box: Box One .*drawn by an agent.*\nknob 74 Cutoff -> osc\.freq\nfader 7 -> osc\.level/);
        expect(await tool('devices', { device: 'box', join: [{ control: 'Wheel', to: 'osc.freq' }] })).toMatchObject({ ok: false, text: 'Nothing was joined: box has no control Wheel to join' });
        useDevices.setState({ here: [], learned: {}, drawn: {} });
    });

    it('writes a part anew while it goes round, and it comes on the bar', async () => {
        const song = useArrangementStore.getState;
        const keysOf = (name: string) => song().arrangement!.tracks.find((track) => track.id === name || track.name === name)?.clips.flatMap((clip) => {
            const source = song().arrangement!.sources?.[clip.sourceId];
            return source?.kind === 'midi' ? source.notes.map(({ pitch }) => pitch) : [];
        }) ?? [];
        await given(['node anew audio.synth']);
        const made = await edit('track anew-lead -> anew', 'tempo 240', 'clear anew-lead', 'notes anew-lead 1 C4 D4 E4 F4 C4 D4 E4 F4', 'loop 1 2', 'play 1');
        expect(made, made.text).toMatchObject({ ok: true });
        await until('the song to play', () => song().isPlaying);
        const lead = song().arrangement!.tracks.find((track) => track.id === 'anew-lead' || track.name === 'Anew lead')!.id!;

        // Nothing of what waits is in the song yet, and an agent and the person see that it waits.
        const next = await edit('at 2', 'clear anew-lead 1 2', 'notes anew-lead 1 x2 G5 A5 B5 C6', 'set anew-lead.gain -6');
        expect(next, next.text).toMatchObject({ ok: true });
        expect(next.text).toMatch(/That comes at bar \d/);
        const later = await edit('at 3', 'drop anew-lead');
        expect(later.ok, later.text).toBe(true);
        const patch = await tool('look', { what: 'patch' });
        expect(patch.text).toMatch(/# at bar \d: anew-lead plays what was written for it/);

        await until('the new part', () => keysOf(lead).includes(79));
        expect(keysOf(lead)).not.toContain(60);
        expect(song().arrangement!.tracks.find((track) => track.id === lead)?.gainDb).toBeCloseTo(-6);
        await until('the lead to go', () => song().arrangement!.tracks.find((track) => track.id === lead)?.mute);
        await until('nothing to wait any more', () => song().comesIn.length === 0);
        await until('the file', () => [...songFile()!.nodes.values()].some((node) => node.kind === 'track' && node.sets.get('mute') === '1'));

        // Called off, it stays as it is. Lines right below that would be lost, so nothing of such an edit is done.
        expect((await edit('at next', 'bring anew-lead')).ok).toBe(true);
        const refused = await edit('set anew-lead.gain 3', 'at off', 'bring anew-lead');
        expect(refused).toMatchObject({ ok: false, text: expect.stringContaining('below `at off`') as string });
        expect((await edit('set anew-lead.gain 3', 'at 900', 'bring nobody')).ok).toBe(false);
        expect(song().arrangement!.tracks.find((track) => track.id === lead)?.gainDb).toBeCloseTo(-6);
        expect(await edit('at off')).toMatchObject({ ok: true, text: expect.stringContaining('Nothing waits') as string });
        expect((await tool('transport', { do: 'wait', at: 'next' })).text).toContain('It is there: bar');
        expect((await tool('transport', { do: 'wait', at: 'next' })).text).toContain('It is there: bar');
        expect(song().arrangement!.tracks.find((track) => track.id === lead)?.mute).toBe(true);

        // A part of this very edit is a place to wait for, and what comes sooner is there for what comes later.
        const parts = await edit('node other audio.synth', 'section 1 2 Riff', 'at Riff', 'track echo -> other', 'notes echo 1 C5', 'at 40', 'clear echo', 'set echo.gain -3');
        expect(parts.ok, parts.text).toBe(true);
        expect((await edit('set anew-lead.gain 2', 'at 40', 'set nobody.gain 1')).ok).toBe(false);
        expect(song().arrangement!.tracks.find((track) => track.id === lead)?.gainDb).toBeCloseTo(-6);
        expect((await edit('at off')).ok).toBe(true);

        // What would be heard before the bar is not made below the line: a tone, a sound that is there sent into something new, a dial that is there moved.
        for (const heard of [['node fifth audio.sine freq=330'], ['node room audio.reverb', 'wire other.audio -> room.audio'], ['node sway ctl.lfo', 'wire sway.value -> other.cutoff']]) {
            expect((await edit('at 40', ...heard)).text).toContain('above the line `at`');
        }
        expect(binding.model().patch.nodes.has('fifth')).toBe(false);

        // What is about the whole song is said before the line.
        expect((await edit('at next', 'tempo 90')).text).toContain('tempo 1=120 17=140 steps');
        expect((await edit('at Nowhere', 'bring anew-lead')).text).toContain('there is no section Nowhere');
        await edit('stop');
        expect((await tool('transport', { do: 'wait' })).text).toContain('stands');
        await until('the song to stand', () => !song().isPlaying);
        expect((await edit('at 5', 'bring anew-lead')).text).toContain('The song stands');
        expect(song().arrangement!.tracks.find((track) => track.id === lead)?.mute).toBeFalsy();
        await edit('loop off', 'del anew-lead', 'del echo', 'del anew', 'del other');
    });

    it('takes back its own last change with `undo`, and nothing that came after it', async () => {
        await given(START);
        const by = (who: string, lines: string) => runAskTool('edit', { lines }, { label: who });
        const has = (line: string) => patchNow().nodes.has(line);
        expect((await by('Pi', 'undo')).text).toContain('no change of yours');
        await by('Pi', 'node one audio.gain');
        await by('Pi', 'node drums instrument.drums\nwire drums.audio -> out.audio\ntrack beat -> drums\nnotes beat 1 kick snare');
        expect(useArrangementStore.getState().arrangement?.tracks).toHaveLength(1);
        expect((await tool('look', { what: 'song', of: '1' })).text).toMatch(/^tempo \d+\nsection 1 2 Riff\nnotes beat 1 kick\nnotes beat 1\.2 snare$/);
        expect(await tool('look', { what: 'song', of: 'Bridge' })).toMatchObject({ ok: false, text: expect.stringContaining('no section Bridge') });
        expect(await by('Pi', 'undo')).toMatchObject({ ok: true, changed: true });
        expect([has('drums'), has('one')]).toEqual([false, true]);
        expect(useArrangementStore.getState().arrangement?.tracks ?? []).toHaveLength(0);
        // What somebody else did after it stays, and so does what lies under that.
        await by('Codex', 'node two audio.gain');
        expect(await by('Pi', 'undo')).toMatchObject({ ok: false, text: expect.stringContaining('"Codex" came after your last change') });
        expect(await by('Codex', 'undo\nnode three audio.gain')).toMatchObject({ ok: true });
        await until('the patch file', () => has('three'));
        expect([has('one'), has('two')]).toEqual([true, false]);
        // Taken back by the person, there is nothing more to take back.
        history().undo();
        await binding.idle();
        expect(await by('Codex', 'undo')).toMatchObject({ ok: false, text: expect.stringContaining('took your last change back themselves') });
        expect(await by('Pi', 'node four audio.gain\nundo')).toMatchObject({ ok: false, text: expect.stringContaining('first line') });
        expect(await by('Pi', 'undo')).toMatchObject({ ok: true });
        await until('the patch file', () => !has('one'));
    });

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
            const done = await tool('write_node', tremolo);
            expect(done.text).toBe(WRITTEN);
            expect(done.ok).toBe(true);
            // Written once, through the app's write alone: no path, no allow.
            expect(asked.map((a) => a.command)).toEqual(['core_write_kind']);
            expect(asked[0]!.args).toEqual({ kind: 'made.trem', ports: 'kind made.trem\nin audio stream\nin rate value default=4 min=0.1 max=20\nout audio stream fail=bypass\n', source: `${tremolo.source}\n`, language: 'sig' });
            expect(readdirSync(join(dir, 'kinds', 'made.trem')).sort()).toEqual(['kind.oj', 'kind.sig']);
            // One node of it, in the patch file, as one step of undo.
            const placed = await until('the node in the patch file', () => [...patchNow().nodes].find(([, n]) => n.kind === 'made.trem')?.[0]);
            expect(done.touched).toEqual([placed]);
            expect(binding.model().kinds.get('made.trem')).toMatchObject({ written: true, allowed: false });
            expect(history().entries.map((e) => e.label)).toEqual(['Write made.trem']);
            // Again: a new version, and no second node.
            const again = await tool('write_node', { ...tremolo, source: 'audio = audio * (0.25 + 0.75 * sine(rate))' });
            expect(again).toMatchObject({ ok: true, text: WRITTEN, touched: [placed] });
            expect([...patchNow().nodes.values()].filter((n) => n.kind === 'made.trem')).toHaveLength(1);
            expect(history().entries).toHaveLength(1);
            expect(asked.map((a) => a.command)).toEqual(['core_write_kind', 'core_write_kind']);
            // Ctrl+Z takes the node away; the folder stays.
            history().undo();
            await until('the node taken back', () => ![...patchNow().nodes.values()].some((n) => n.kind === 'made.trem'));
            expect(existsSync(join(dir, 'kinds', 'made.trem', 'kind.sig'))).toBe(true);
        }, 30_000);

        it('answers with the compiler\'s error, and places nothing', async () => {
            const broken = await tool('write_node', { name: 'half', ports: 'in audio stream\nout audio stream', source: 'audio = audio *\n' });
            expect(broken.ok).toBe(false);
            expect(broken.text).toMatch(/^write_node: made\.half does not build: kind\.sig line \d+, column \d+: /);
            expect([...patchNow().nodes.values()].some((n) => n.kind === 'made.half')).toBe(false);
            expect(history().entries).toHaveLength(0);
            const unknown = await tool('write_node', { name: 'half', ports: 'in audio stream\nout audio stream', source: 'audio = audio * cutof\n' });
            expect(unknown.text).toContain("there is no 'cutof'");
            expect(asked.map((a) => a.command)).toEqual(['core_write_kind', 'core_write_kind']);
        }, 30_000);

        it('places one node when two calls for one new kind come at once, and answers each for its own version', async () => {
            const twice = { name: 'twice', ports: 'in audio stream\nout audio stream fail=bypass', source: 'audio = audio * 0.5' };
            const [first, second] = await Promise.all([
                tool('write_node', twice),
                tool('write_node', { ...twice, source: 'audio = audio * 0.25 +' }),
            ]);
            expect(first).toMatchObject({ ok: true, text: WRITTEN });
            // The second is the engine's verdict on its own version, not the first's.
            expect(second).toMatchObject({ ok: false, text: expect.stringMatching(/^write_node: made\.twice does not build: kind\.sig line 1, /) });
            const third = await tool('write_node', { ...twice, source: 'audio = audio * 0.75' });
            expect(third).toMatchObject({ ok: true, text: WRITTEN, touched: first.touched });
            await until('the node in the patch file', () => [...patchNow().nodes.values()].some((n) => n.kind === 'made.twice'));
            expect([...patchNow().nodes.values()].filter((n) => n.kind === 'made.twice')).toHaveLength(1);
            expect(history().entries.map((e) => e.label)).toEqual(['Write made.twice']);
        }, 30_000);

        it('refuses in a page outside the desktop app, and while the patch is linked with another person\'s', async () => {
            delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
            expect(await tool('write_node', tremolo)).toMatchObject({ ok: false, text: WRITE_OFF_DESKTOP });
            app();
            useCoreRemote.setState({ status: 'linked' });
            expect(await tool('write_node', tremolo)).toMatchObject({ ok: false, text: WRITE_OVER_LINK });
            useCoreRemote.setState({ status: 'off' });
            expect(asked).toEqual([]);
            expect(await tool('write_node', { ...tremolo, name: '../x' })).toMatchObject({ ok: false, text: expect.stringMatching(/^write_node: a name is /) });
            expect(asked).toEqual([]);
            expect(history().entries).toHaveLength(0);
        });
    });
});
