/**
 * Two computers, as two real engines on two copies of one patch: `oj serve
 * a/wobble.oj` and `oj serve b/wobble.oj`, each with a page (a session) and a
 * link, the two links joined by a channel in memory where two pages would have
 * a WebRTC data channel. Edits made on either side reach the other, the layout
 * too; a sample one side lacks comes from the other; an edit that brings in a
 * kind neither shipped nor pinned is held back until it is let through; an
 * undo of an edit the other person changed since is refused; a generator stays
 * each side's own (the other's edits of it never reach the engine, and they
 * are told); two copies that
 * share no history are not linked; and a peer that sends requests the engine
 * knows (`stop`, `audio mute`, `inside ...`) gets none of them to the engine.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Without it this file
 * skips, and says so.
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { attachCoreGraph, type CoreGraphBinding, type CoreNotice } from '../coreGraph';
import { CoreSession } from '../CoreSession';
import { attachCorePresence } from '../corePresence';
import { createCorePresenceStore, type CorePresenceStore } from '../corePresenceStore';
import { RemoteLink, UNRELATED, type LinkState } from '../coreRemote';
import { channelPair } from './channelPair';
import type { PeerChannel } from '../coreRemoteChannel';
import { droppedCount } from '../coreRemoteStore';
import { docFromLines, type CoreDoc } from '../protocol';
import { NodeSocket } from './nodeSocket';
import { CORE, engineEnv, OJ, skipWithoutOj } from './ojBinary';
import './kindsRun';

const SKIP = skipWithoutOj();

const KICK = 'e64574dc2c2eb8c2c4ef6d42daae2751d37c9d46055a51ebb98cdf836b316d0c';
const TONE_MANIFEST = 'kind my.tone\nin level value default=0.5 min=0 max=1 -> osc.level\nout audio stream <- osc.audio\n';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what: string, done: () => boolean, ms = 20_000): Promise<void> {
    const end = Date.now() + ms;
    while (!done()) {
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await wait(25);
    }
}

/** A folder with a copy of the patch, a project kind beside it, and the environment its engine runs in. */
function project(root: string, name: string): string {
    const dir = join(root, name);
    mkdirSync(join(dir, 'kinds/my.tone'), { recursive: true });
    writeFileSync(join(dir, 'kinds/my.tone/kind.oj'), TONE_MANIFEST);
    writeFileSync(join(dir, 'kinds/my.tone/patch.oj'), 'node osc audio.sine freq=220\n');
    writeFileSync(join(dir, 'kinds/my.tone/README.md'), 'A sine.\n');
    return dir;
}

function env(root: string, peer: string): NodeJS.ProcessEnv {
    // Each computer its own name to sign with, its own shared blob folder (none), and its own grants.
    // No key for a generator: one allowed here fails before it reaches the network.
    const environment = engineEnv({ OJ_PEER: peer, OJ_BLOBS: '', OJ_TRUST: 'open', HOME: join(root, `home-${peer}`), OPENAI_API_KEY: '' });
    delete environment.OJ_GRANTS;
    return environment;
}

/** Serve a patch; the engine goes into `engines` as soon as it is started, so it is stopped even if it never opens its door. */
async function serve(patch: string, environment: NodeJS.ProcessEnv, engines: ChildProcess[], more: string[] = []): Promise<{ engine: ChildProcess; url: string; word: string }> {
    const engine = spawn(OJ!, ['serve', patch, '--ws', '127.0.0.1:0', ...more], { cwd: join(patch, '..'), env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
    engines.push(engine);
    let door = '';
    await until(`the door of ${patch}`, () => {
        door = existsSync(`${patch}.ws`) ? readFileSync(`${patch}.ws`, 'utf8').trim() : '';
        return door.includes(' ');
    }, 90_000);
    const [url, word] = door.split(/\s+/) as [string, string];
    return { engine, url, word };
}

function listing(dir: string): string {
    const out: string[] = [];
    const walk = (at: string) => {
        for (const entry of readdirSync(at, { withFileTypes: true })) {
            const path = join(at, entry.name);
            if (entry.name === '.cache') continue;
            if (entry.isDirectory()) walk(path);
            else out.push(`${path} ${readFileSync(path, 'utf8')}`);
        }
    };
    walk(dir);
    return out.sort().join('\n');
}

describe.skipIf(SKIP)('two engines on two computers, linked page to page', () => {
    let root = '';
    let fileA = '';
    let fileB = '';
    const engines: ChildProcess[] = [];
    let doorA = { url: '', word: '' };
    let doorB = { url: '', word: '' };
    let a: CoreSession;
    let b: CoreSession;
    let binding: CoreGraphBinding;
    let presenceA: CorePresenceStore;
    let presenceB: CorePresenceStore;
    let linkA: RemoteLink;
    let linkB: RemoteLink;
    let holdOnB = true;
    const leave: Array<() => void> = [];
    const notices: CoreNotice[] = [];

    const patchOf = (file: string): CoreDoc => docFromLines(readFileSync(file, 'utf8').split('\n'));
    const history = () => useHistoryStore.getState();
    const settle = async () => {
        await binding.idle();
        await wait(50);
        await binding.idle();
    };
    const open = (door: { url: string; word: string }) => new CoreSession({ ...door, socket: (at) => new NodeSocket(at), reconnect: false });
    const link = (door: { url: string; word: string }, channel: PeerChannel, presence: CorePresenceStore, hold: () => boolean) =>
        new RemoteLink({ door, channel, socket: (at) => new NodeSocket(at), self: () => presence.getState().self, hold });

    beforeAll(async () => {
        root = mkdtempSync(join(tmpdir(), 'oj-remote-'));
        const dirA = project(root, 'a');
        const dirB = project(root, 'b');
        fileA = join(dirA, 'wobble.oj');
        fileB = join(dirB, 'wobble.oj');
        copyFileSync(join(CORE, 'examples/wobble.oj'), fileA);
        // One copy given a layout and a log, then handed to the other computer whole.
        const envA = env(root, 'ann');
        const envB = env(root, 'bob');
        for (const args of [['layout', fileA], ['merge', fileA]]) {
            const ran = spawnSync(OJ!, args, { env: envA, encoding: 'utf8' });
            expect(ran.status, ran.stderr).toBe(0);
        }
        for (const name of readdirSync(dirA).filter((n) => n.startsWith('wobble.oj'))) copyFileSync(join(dirA, name), join(dirB, name));
        // Each allows a generator on its own computer, so either can add one.
        for (const [file, environment] of [[fileA, envA], [fileB, envB]] as const) {
            mkdirSync(environment.HOME!, { recursive: true });
            const granted = spawnSync(OJ!, ['grant', 'picture.openai', file], { env: environment, input: 'y\n', encoding: 'utf8' });
            expect(granted.status, granted.stderr).toBe(0);
        }
        // Only A has the kick drum's bytes.
        mkdirSync(`${fileA}.blobs`, { recursive: true });
        copyFileSync(join(CORE, `examples/kick.oj.blobs/${KICK}`), join(`${fileA}.blobs`, KICK));

        const servedA = await serve(fileA, envA, engines);
        const servedB = await serve(fileB, envB, engines, ['--device', 'null']);
        doorA = servedA;
        doorB = servedB;
        a = open(doorA);
        b = open(doorB);
        binding = attachCoreGraph(a);
        binding.onNotice((n) => notices.push(n));
        presenceA = createCorePresenceStore();
        presenceB = createCorePresenceStore();
        leave.push(attachCorePresence(a, { store: presenceA, storage: null }), attachCorePresence(b, { store: presenceB, storage: null }));
        useHistoryStore.getState().clear();
        await Promise.all([a.connect(), b.connect()]);
        presenceA.getState().setName('Ann');
        presenceB.getState().setName('Bob');

        const [channelA, channelB] = channelPair();
        linkA = link(doorA, channelA, presenceA, () => true);
        linkB = link(doorB, channelB, presenceB, () => holdOnB);
        await Promise.all([linkA.start(), linkB.start()]);
        await until('both links are linked', () => linkA.current.status === 'linked' && linkB.current.status === 'linked');
        await settle();
    }, 180_000);

    afterAll(async () => {
        linkA?.end();
        linkB?.end();
        for (const off of leave) off();
        a?.close();
        b?.close();
        binding?.detach();
        for (const engine of engines) engine.kill();
        useHistoryStore.getState().clear();
        if (root) rmSync(root, { recursive: true, force: true });
    });

    it('takes the edits of each side into the other, the layout too', async () => {
        expect(await binding.setInput('osc', 'freq', '220', 'Set freq')).toBe(true);
        await until('B hears A\'s edit', () => b.patch.nodes.get('osc')?.sets.get('freq') === '220');
        expect(patchOf(fileB).nodes.get('osc')?.sets.get('freq')).toBe('220');

        expect((await b.edit(['set lp.cutoff 900', 'node extra ctl.lfo rate=3'])).ok).toBe(true);
        await until('A hears B\'s edits', () => a.patch.nodes.has('extra') && a.patch.nodes.get('lp')?.sets.get('cutoff') === '900');
        expect(useGraphStore.getState().nodes.has('extra')).toBe(true);

        expect((await b.edit(['layout set osc.x 640'])).ok).toBe(true);
        await until('A\'s layout follows B\'s', () => a.layout.nodes.get('osc')?.sets.get('x') === '640');
        expect((await a.edit(['layout node hint draw.text x=10 y=20 text="from ann"'])).ok).toBe(true);
        await until('B\'s layout follows A\'s', () => b.layout.nodes.get('hint')?.sets.get('text') === '"from ann"');
        expect(linkA.current.received).toBeGreaterThan(0);
        expect(linkB.current.received).toBeGreaterThan(0);
    });

    it('shows each person to the other, marked remote, and takes them away when the link ends', async () => {
        await until('A sees Bob as remote', () => presenceA.getState().peers.some((p) => p.name === 'Bob' && p.remote === true));
        await until('B sees Ann as remote', () => presenceB.getState().peers.some((p) => p.name === 'Ann' && p.remote === true));
        expect(linkA.current.peerName).toBe('Bob');
        expect(linkB.current.peerName).toBe('Ann');
    });

    it('brings a sample the other side lacks', async () => {
        expect((await a.edit([`node kick audio.sample sample=blob:${KICK}:kick.wav`])).ok).toBe(true);
        await until('B has the bytes', () => existsSync(join(`${fileB}.blobs`, KICK)), 30_000);
        expect(readFileSync(join(`${fileB}.blobs`, KICK))).toEqual(readFileSync(join(CORE, `examples/kick.oj.blobs/${KICK}`)));
        expect(await b.missingBlobs()).toEqual([]);
    });

    it('holds back an edit that brings in a kind this patch does not pin, until it is let through', async () => {
        expect((await a.edit(['node saw2 audio.saw freq=330'])).ok).toBe(true);
        await until('B takes a shipped kind at once', () => b.patch.nodes.has('saw2'));

        // Two edits: one is passed on as what it comes to, a node made with the last value.
        for (const line of ['node tone my.tone level=0.2', 'set tone.level 0.3']) expect((await a.edit([line])).ok).toBe(true);
        await until('B holds it back', () => linkB.current.held.some((h) => h.kind === 'my.tone'));
        await wait(300);
        expect(b.patch.nodes.has('tone')).toBe(false);
        // The set on the held node waits with it.
        expect(linkB.current.held).toEqual([{ kind: 'my.tone', count: 2 }]);

        linkB.letThrough('my.tone');
        await until('B takes it once let through', () => b.patch.nodes.get('tone')?.sets.get('level') === '0.3');
        expect(linkB.current.held).toEqual([]);

        // Let through, the kind passes on this link from now on.
        expect((await a.edit(['node tone2 my.tone'])).ok).toBe(true);
        await until('B takes the next one', () => b.patch.nodes.has('tone2'));

        // With the setting off, a kind not pinned passes at once; on the other side too it is held only where it is on.
        holdOnB = false;
        expect((await a.edit(['kind saw2 my.tone'])).ok).toBe(true);
        await until('B takes the swap', () => b.patch.nodes.get('saw2')?.kind === 'my.tone');
        holdOnB = true;
    });

    it('refuses an undo of an edit the other person has changed since', async () => {
        const freqA = () => patchOf(fileA).nodes.get('osc')?.sets.get('freq');
        expect(await binding.setInput('osc', 'freq', '150', 'Set freq again')).toBe(true);
        await until('B has 150', () => b.patch.nodes.get('osc')?.sets.get('freq') === '150');
        expect((await b.edit(['set osc.freq 440'])).ok).toBe(true);
        // A merged edit reaches A's own session as an `op` line, from elsewhere.
        await until('A hears B\'s change', () => a.patch.nodes.get('osc')?.sets.get('freq') === '440');
        history().undo();
        await settle();
        expect(freqA()).toBe('440');
        expect(notices.at(-1)?.text).toContain('Not undone: osc.freq was changed elsewhere');
    });

    it('keeps a generator each side\'s own: the other\'s edits of it never reach the engine, and they are told', async () => {
        // Each engine may run the worker, but has no key: nothing is made, nothing reaches the network.
        expect((await b.edit(['node gen picture.openai prompt="a fox"'])).ok).toBe(true);
        await until('A does not take it, and says so', () => linkB.current.notTaken === 1);
        expect(a.patch.nodes.has('gen')).toBe(false);
        expect(linkA.current.dropped['host-only']).toBe(1);

        // A makes one of the same name, points it elsewhere, words it, and wires words into it.
        expect((await a.edit(['node gen picture.openai'])).ok).toBe(true);
        expect((await a.edit(['set gen.url "http://127.0.0.1:9/v1"', 'set gen.prompt "a cat"'])).ok).toBe(true);
        expect((await a.edit(['node words text.join a="a cat"', 'wire words.text -> gen.prompt'])).ok).toBe(true);
        // The ordinary node passes; every edit of the generator is told back.
        await until('B takes the words node', () => b.patch.nodes.has('words'));
        await until('A is told of four', () => linkA.current.notTaken === 4);
        const gen = b.patch.nodes.get('gen');
        expect(gen?.sets.get('prompt')).toBe('"a fox"');
        expect(gen?.sets.has('url')).toBe(false);
        expect(b.patch.wires.has('gen.prompt')).toBe(false);
        expect(patchOf(fileB).nodes.get('gen')?.sets.has('url')).toBe(false);

        // B's own edits of its generator are its own; an ordinary edit of A's still passes.
        expect((await b.edit(['set gen.prompt "a dog"'])).ok).toBe(true);
        expect(b.patch.nodes.get('gen')?.sets.get('prompt')).toBe('"a dog"');
        expect((await a.edit(['set words.a "a bird"'])).ok).toBe(true);
        await until('B takes it', () => b.patch.nodes.get('words')?.sets.get('a') === '"a bird"');
        await until('B is told of its own edit too', () => linkB.current.notTaken === 2);
        expect(a.patch.nodes.get('gen')?.sets.get('prompt')).toBe('"a cat"');

        // Each takes its own away; a removal passes, and removes only what its author had seen.
        expect((await b.edit(['del gen'])).ok).toBe(true);
        expect((await a.edit(['del gen', 'del words'])).ok).toBe(true);
        await until('B has neither', () => !b.patch.nodes.has('gen') && !b.patch.nodes.has('words'));
    });

    it('lets nothing but edits, presence and blobs from a peer reach the engine', async () => {
        const [fake, mine] = channelPair();
        const states: LinkState[] = [];
        const guarded = new RemoteLink({ door: doorB, channel: mine, socket: (at) => new NodeSocket(at), self: () => presenceB.getState().self, hold: () => true, onState: (s) => states.push(s) });
        const heard: string[] = [];
        fake.onmessage = (data) => heard.push(String(data));
        await guarded.start();
        fake.send('hello 1');
        fake.send('synced');
        await until('the guarded link is linked', () => guarded.current.status === 'linked');
        const kindsBefore = listing(join(fileB, '..', 'kinds'));
        const forbidden = [
            'stop',
            'audio mute',
            'audio device null',
            'inside my.tone set osc.freq 999',
            'inside my.tone in more value default=1 -> osc.freq',
            'group group.9 g osc',
            'ungroup osc',
            'keep ' + KICK + ' 10',
            'scan',
            'editor-open osc',
            'restart osc',
            'save osc',
            'fire lfo.rate',
            'note osc on 60',
            'transport stop',
            'set osc.freq 1',
            'del osc',
            'layout node x place x=1 y=1',
            'merge 1.0@x node evil audio.saw',
            'layout merge 1.0@x node evil place',
            'fetch ' + KICK,
            'stamped 9999999999999.0@x node evil audio.saw\nstop',
            'here name="x"\naudio mute',
            'stamped not a stamp',
            'x'.repeat(200 * 1024),
        ];
        for (const line of forbidden) fake.send(line);
        await until('every forbidden message is dropped', () => droppedCount(guarded.current.dropped) === forbidden.length);
        // The engine runs, plays, is not muted, has its nodes, and no kind file changed.
        const audio = await b.audio();
        expect(audio?.muted).toBe(false);
        expect(b.status).toBe('live');
        expect(b.patch.nodes.has('osc')).toBe(true);
        expect(b.patch.nodes.has('evil')).toBe(false);
        expect(listing(join(fileB, '..', 'kinds'))).toBe(kindsBefore);
        expect(existsSync(join(fileB, '..', 'kinds/group.9'))).toBe(false);
        expect(patchOf(fileB).nodes.get('osc')?.sets.get('freq')).toBe('440');
        // And nothing it was sent went back to the peer as an answer: only the link's own lines.
        expect(heard.every((line) => /^(hello|stamped|layout stamped|synced|here|missing|blob|bye)( |$)/.test(line))).toBe(true);
        guarded.end();
        expect(states.at(-1)?.status).toBe('lost');
    });

    it('refuses to link two copies that share no history, and says why', async () => {
        const dirC = project(root, 'c');
        const fileC = join(dirC, 'wobble.oj');
        copyFileSync(join(CORE, 'examples/wobble.oj'), fileC);
        const envC = env(root, 'cat');
        expect(spawnSync(OJ!, ['merge', fileC], { env: envC, encoding: 'utf8' }).status).toBe(0);
        const servedC = await serve(fileC, envC, engines);
        const [toB, toC] = channelPair();
        const onB = link(doorB, toB, presenceB, () => true);
        const onC = link(servedC, toC, createCorePresenceStore(), () => true);
        await Promise.all([onB.start(), onC.start()]);
        await until('both refuse', () => onB.current.status === 'refused' && onC.current.status === 'refused');
        expect(onB.current.detail).toBe(UNRELATED);
        // Nothing of C reached B.
        expect(b.patch.nodes.size).toBe(patchOf(fileB).nodes.size);
        expect(patchOf(fileC).nodes.has('extra')).toBe(false);
    }, 120_000);

    it('says the link is lost when the other side leaves', async () => {
        linkA.end();
        await until('B hears that Ann left', () => linkB.current.status === 'lost');
        expect(linkB.current.detail).toContain('Ann');
        await until('Ann is gone from B\'s people', () => !presenceB.getState().peers.some((p) => p.remote));
    });
});
