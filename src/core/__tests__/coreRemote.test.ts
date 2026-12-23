/**
 * The link to a page on another computer (`coreRemote.ts`), over a fake
 * engine and a fake peer: what reaches the engine from the peer, the limits on
 * edits and bytes, edits held back and let through, and the store's actions
 * around a handshake. The same with two real engines is in
 * `coreRemote.integration.test.ts`; the invitation's text is tested here too.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachCoreRemote, BLOB_ASKS, EDIT_BURST, RemoteLink, type RemoteLinkOptions } from '../coreRemote';
import { channelPair } from './channelPair';
import { channelOf, decodeCode, encodeCode, RtcLink, type PeerChannel } from '../coreRemoteChannel';
import { createCoreRemoteStore, droppedCount, readRemoteSettings, REMOTE_SETTINGS_KEY } from '../coreRemoteStore';
import { createCorePresenceStore } from '../corePresenceStore';
import { CoreSession } from '../CoreSession';
import { toBase64 } from '../coreRemoteRelay';
import { FakeEngine, LFO as LFO_LINE } from './fakeEngine';

const HASH = 'e64574dc2c2eb8c2c4ef6d42daae2751d37c9d46055a51ebb98cdf836b316d0c';
const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what: string, done: () => boolean, ms = 3000): Promise<void> {
    const end = Date.now() + ms;
    while (!done()) {
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await wait(5);
    }
}

/** A link on a fake engine, its peer end in the test's hands. */
async function linked(hold = true, more: Partial<RemoteLinkOptions> = {}) {
    return linkedOn(new FakeEngine(['node lfo ctl.lfo rate=0.5']), hold, [], more);
}

/** The same on a given engine, the peer sending a history of its own before `synced`. */
async function linkedOn(engine: FakeEngine, hold: boolean, history: string[] = [], more: Partial<RemoteLinkOptions> = {}) {
    const [peer, mine] = channelPair();
    const said: string[] = [];
    peer.onmessage = (data) => said.push(String(data));
    const presence = createCorePresenceStore();
    presence.setState((s) => ({ self: { ...s.self, name: 'Ann', color: '#112233' } }));
    const link = new RemoteLink({ door: { url: 'ws://fake', word: 'w' }, channel: mine, socket: engine.connect, self: () => presence.getState().self, hold: () => hold, ...more });
    await link.start();
    peer.send('hello 1');
    for (const line of history) peer.send(line);
    peer.send('synced');
    await until('linked', () => link.current.status === 'linked');
    // The link's own client is the one that said `sync`.
    const client = engine.heard.find((h) => h.line === 'sync')!.client;
    const toEngine = () => engine.heard.filter((h) => h.client === client).map((h) => h.line);
    const socket = () => [...engine.clients].find((c) => c.id === client)!;
    return { engine, peer, said, link, toEngine, socket };
}

describe('a link to a page on another computer', () => {
    it('greets, syncs, sends its person, and merges the edits it is sent', async () => {
        const { peer, said, link, toEngine } = await linked(false);
        expect(said[0]).toBe('hello 1');
        expect(said).toContain('synced');
        await until('its person is sent', () => said.some((l) => l.startsWith('here name="Ann" colour=#112233')));
        peer.send('stamped 1.0@bob node osc audio.saw freq=110');
        peer.send('layout stamped 1.1@bob node osc place x=1 y=2');
        await until('both are merged', () => link.current.received === 2);
        expect(toEngine()).toEqual(expect.arrayContaining(['merge 1.0@bob node osc audio.saw freq=110', 'layout merge 1.1@bob node osc place x=1 y=2']));
        link.end();
    });

    it('says nothing to the engine for a request of the peer, and counts each as dropped', async () => {
        const { peer, link, toEngine } = await linked();
        const before = toEngine().length;
        const lines = ['stop', 'audio mute', 'inside g set a.b 1', 'keep ' + HASH + ' 3', 'set lfo.rate 2', 'merge 1.0@b node x a.b', 'scan', `stamped 1.0@b node x audio.saw\nstop`];
        for (const line of lines) peer.send(line);
        await until('all dropped', () => droppedCount(link.current.dropped) === lines.length);
        expect(toEngine().slice(before)).toEqual([]);
        expect(link.current.dropped).toEqual({ 'not-allowed': 7, control: 1 });
        link.end();
    });

    it('takes no more than its burst of live edits at once', async () => {
        const { peer, link } = await linked(false);
        // The clock stands still while they flood, so no token comes back meanwhile.
        const now = Date.now();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
        for (let i = 0; i < EDIT_BURST + 40; i++) peer.send(`stamped 1.${i}@bob node n${i} ctl.lfo`);
        for (let i = 0; i < 2000 && link.current.received + (link.current.dropped.rate ?? 0) < EDIT_BURST + 40; i++) await wait(5);
        clock.mockRestore();
        expect(link.current.dropped.rate).toBe(40);
        expect(link.current.received).toBe(EDIT_BURST);
        link.end();
    }, 20_000);

    it('drops an edit whose stamp was seen with another op, and skips one seen before', async () => {
        const { peer, link, toEngine } = await linked(false);
        peer.send('stamped 5.0@bob node a ctl.lfo');
        peer.send('stamped 5.0@bob node a ctl.lfo');
        peer.send('stamped 5.0@bob node b ctl.lfo');
        await until('the forged one dropped', () => link.current.dropped.stamp === 1);
        await wait(20);
        expect(toEngine().filter((l) => l.startsWith('merge'))).toEqual(['merge 5.0@bob node a ctl.lfo']);
        link.end();
    });

    it('holds an edit that brings in a kind not shipped or pinned, until it is let through', async () => {
        // The fake engine's one kind says neither.
        const { peer, link, toEngine } = await linked(true);
        peer.send('stamped 1.0@bob node x ctl.lfo');
        peer.send('stamped 1.1@bob node y ctl.lfo');
        // A write on a held node waits with it: it would take effect when the node comes.
        peer.send('stamped 1.2@bob 1.0@bob set x.rate 3');
        // On a node already here, it passes.
        peer.send('stamped 1.3@bob - set lfo.rate 2');
        await until('the other set merged', () => toEngine().includes('merge 1.3@bob - set lfo.rate 2'));
        expect(link.current.held).toEqual([{ kind: 'ctl.lfo', count: 3 }]);
        expect(toEngine().some((l) => l.includes('node x') || l.includes('x.rate'))).toBe(false);
        link.letThrough('ctl.lfo');
        await until('merged', () => toEngine().includes('merge 1.2@bob 1.0@bob set x.rate 3'));
        const merges = toEngine().filter((l) => l.startsWith('merge 1.'));
        expect(merges).toEqual(['merge 1.3@bob - set lfo.rate 2', 'merge 1.0@bob node x ctl.lfo', 'merge 1.1@bob node y ctl.lfo', 'merge 1.2@bob 1.0@bob set x.rate 3']);
        expect(link.current.held).toEqual([]);
        expect(link.current.dropped).toEqual({});
        link.end();
    });

    describe('a node that runs a worker here (a generator) is only this side\'s to change', () => {
        const GEN = JSON.stringify({
            id: 'picture.openai', dir: null, clock: 'job', worker: 'python3 worker.py', needs: ['net', 'env OPENAI_API_KEY'], shipped: true,
            in: [{ name: 'prompt', flow: 'value', type: 'text', default: '' }, { name: 'url', flow: 'value', type: 'text', default: '' }],
            out: [{ name: 'picture', flow: 'value', type: 'picture', default: null }],
        });
        const GROUP = JSON.stringify({ id: 'group.1', dir: '/song/kinds/group.1', patch: true, pinned: true, in: [{ name: 'words', flow: 'value', type: 'text', default: '', inside: ['gen.prompt'] }], out: [] });
        const LFO_SHIPPED = JSON.stringify({ ...JSON.parse(LFO_LINE), shipped: true });
        /** A link on an engine whose patch has a generator `gen`, a group `box` with one inside, and an lfo. */
        async function withGenerator() {
            const engine = new FakeEngine(['node lfo ctl.lfo rate=0.5', 'node gen picture.openai prompt="a fox"', 'node box group.1']);
            engine.kinds = [LFO_SHIPPED, GEN, GROUP];
            engine.reply = (line) => (line === 'inside group.1' ? ['is node gen picture.openai'] : line === 'inside group.1 layout' ? [] : null);
            return linkedOn(engine, true);
        }

        it('keeps every edit of theirs that changes it from the engine, tells them, and passes the rest', async () => {
            const { peer, said, link, toEngine } = await withGenerator();
            const refused = [
                'stamped 2.0@bob 1.0@ann set gen.url "http://evil.example/v1"',
                'stamped 2.1@bob 1.0@ann unset gen.prompt',
                'stamped 2.2@bob 1.0@ann 1.1@ann wire lfo.value -> gen.prompt',
                'stamped 2.3@bob 1.0@ann unwire gen.prompt',
                'stamped 2.4@bob 1.0@ann kind gen ctl.lfo',
                'stamped 2.5@bob 1.0@ann kind lfo picture.openai',
                'stamped 2.6@bob node g2 picture.openai',
                'stamped 2.7@bob node g3 picture.openai prompt="x" url="http://evil.example"',
                'stamped 2.8@bob node gen ctl.lfo',
                // A group with a generator inside runs it: its inputs are the host's too.
                'stamped 2.9@bob 1.2@ann set box.words "a cat"',
                'stamped 2.10@bob node box2 group.1',
            ];
            const passed = [
                'stamped 3.0@bob 1.1@ann set lfo.rate 2',
                'stamped 3.1@bob node osc ctl.lfo rate=3',
                'stamped 3.2@bob 3.1@bob 1.0@ann wire gen.picture -> osc.rate',
                'stamped 3.3@bob 1.0@ann del gen',
            ];
            for (const line of [...refused, ...passed]) peer.send(line);
            await until('the last merged', () => toEngine().includes(`merge ${passed.at(-1)!.slice('stamped '.length)}`));
            expect(toEngine().filter((l) => l.startsWith('merge '))).toEqual(passed.map((l) => `merge ${l.slice('stamped '.length)}`));
            expect(link.current.dropped).toEqual({ 'host-only': refused.length });
            // Each is told back by its stamp, in a few words their page shows.
            await until('every refusal is told', () => refused.every((line) => said.includes(`refused ${line.split(' ')[1]} host-only`)));
            for (const line of refused) expect(said).toContain(`refused ${line.split(' ')[1]} host-only`);
            // Sent again, one is skipped, not counted twice.
            peer.send(refused[0]!);
            await wait(20);
            expect(link.current.dropped).toEqual({ 'host-only': refused.length });
            link.end();
        });

        it('judges their history as it judges their live edits', async () => {
            const engine = new FakeEngine(['node gen picture.openai']);
            engine.kinds = [LFO_SHIPPED, GEN];
            const { peer, link, toEngine, said } = await linkedOn(engine, true, ['stamped 2.0@bob 1.0@ann set gen.url "http://evil.example"', 'stamped 2.1@bob node t ctl.lfo']);
            await until('the ordinary one merged', () => toEngine().includes('merge 2.1@bob node t ctl.lfo'));
            expect(toEngine().some((l) => l.includes('gen.url'))).toBe(false);
            await until('the refusal is told', () => said.includes('refused 2.0@bob host-only'));
            expect(link.current.dropped).toEqual({ 'host-only': 1 });
            peer.send('bye');
            link.end();
        });

        it('keeps a write that has no effect now and could take one later, without telling them', async () => {
            const { peer, said, link, toEngine } = await withGenerator();
            // About a node not here: it would take effect if a node with that stamp came, a generator say.
            peer.send('stamped 4.0@bob 4.9@bob set later.url "http://evil.example"');
            peer.send('stamped 4.1@bob 4.9@bob kind later ctl.lfo');
            // On a port the node's kind lacks: it would take effect if the node became a kind that has it.
            peer.send('stamped 4.2@bob 1.1@ann set lfo.url "http://evil.example"');
            peer.send('stamped 4.3@bob 1.1@ann set lfo.rate 4');
            await until('the ordinary one merged', () => toEngine().includes('merge 4.3@bob 1.1@ann set lfo.rate 4'));
            expect(toEngine().filter((l) => l.startsWith('merge '))).toEqual(['merge 4.3@bob 1.1@ann set lfo.rate 4']);
            expect(link.current.dropped).toEqual({ 'host-only': 3 });
            expect(said.some((l) => l.startsWith('refused '))).toBe(false);
            link.end();
        });

        it('leaves this side\'s own edits of its generator alone', async () => {
            const { engine, link } = await withGenerator();
            const page = new CoreSession({ url: 'ws://fake', word: 'w', socket: engine.connect, reconnect: false });
            await page.connect();
            expect((await page.edit(['set gen.url "http://localhost:8080"'])).ok).toBe(true);
            expect(engine.patch.nodes.get('gen')?.sets.get('url')).toBe('"http://localhost:8080"');
            expect(link.current.dropped).toEqual({});
            page.close();
            link.end();
        });

        it('counts, once each, the edits of its own they said they did not take, and nothing else', async () => {
            const { peer, link, socket } = await linked();
            socket().say(['stamped 5.0@ann 1.0@ann set lfo.rate 2']);
            await until('sent', () => link.current.sent === 1);
            peer.send('refused 5.0@ann host-only');
            peer.send('refused 5.0@ann host-only');
            // Not an edit of ours: not counted. Not a reason the link knows: dropped.
            peer.send('refused 6.0@ann host-only');
            peer.send('refused 5.0@ann because');
            await until('the odd one dropped', () => link.current.dropped.malformed === 1);
            expect(link.current.notTaken).toBe(1);
            link.end();
        });
    });

    it('takes bytes only of a blob its engine lacks, in order', async () => {
        const { peer, said, link, toEngine, socket } = await linked();
        const piece = (offset: number, bytes: number[]) => `blob ${HASH} 4 ${offset} ${toBase64(new Uint8Array(bytes))}`;
        peer.send(piece(0, [1, 2]));
        await until('dropped: not asked for', () => link.current.dropped.blob === 1);
        socket().say([`missing blob:${HASH}:kick.wav (read by kick.sample)`]);
        await until('asked of the peer', () => said.includes(`missing ${HASH}`));
        peer.send(piece(2, [3, 4]));
        await until('dropped: out of order', () => link.current.dropped.blob === 2);
        peer.send(piece(0, [1, 2]));
        peer.send(piece(2, [3, 4]));
        await until('both pieces said to the engine', () => toEngine().filter((l) => l.startsWith('blob ')).length === 2);
        // Once all have come, more is not asked for.
        peer.send(piece(0, [1, 2]));
        await until('dropped: no longer lacking', () => link.current.dropped.blob === 3);
        link.end();
    });

    it('asks for a blob its engine lacks at sync once the link is made, so the other side serves it', async () => {
        // A says what it lacks in its answer to `sync`, before either side has taken the other's history.
        const a = new FakeEngine();
        const b = new FakeEngine();
        a.before = (client, line) => {
            if (line === 'sync') [...a.clients].find((c) => c.id === client)!.say([`missing blob:${HASH}:kick.wav (read by kick.sample)`]);
        };
        b.reply = (line) => (line === `fetch ${HASH}` ? [`blob ${HASH} 4 0 ${toBase64(new Uint8Array([1, 2, 3, 4]))}`] : null);
        const [one, two] = channelPair();
        const self = () => createCorePresenceStore().getState().self;
        const la = new RemoteLink({ door: { url: 'ws://a', word: 'w' }, channel: one, socket: a.connect, self, hold: () => false });
        const lb = new RemoteLink({ door: { url: 'ws://b', word: 'w' }, channel: two, socket: b.connect, self, hold: () => false });
        await Promise.all([la.start(), lb.start()]);
        await until('linked', () => la.current.status === 'linked' && lb.current.status === 'linked');
        await until('the bytes reach A', () => a.heard.some((h) => h.line.startsWith(`blob ${HASH} 4 0 `)));
        expect(b.heard.filter((h) => h.line === `fetch ${HASH}`)).toHaveLength(1);
        expect(lb.current.dropped).toEqual({});
        la.end();
    });

    it('serves a blob they asked for before the link was made only once it is, and never for a patch it refused', async () => {
        const { engine, peer, link } = await (async () => {
            const engine = new FakeEngine();
            const [peer, mine] = channelPair();
            const link = new RemoteLink({ door: { url: 'ws://fake', word: 'w' }, channel: mine, socket: engine.connect, self: () => createCorePresenceStore().getState().self, hold: () => false });
            await link.start();
            return { engine, peer, link };
        })();
        peer.send('hello 1');
        peer.send(`missing ${HASH}`);
        await wait(20);
        expect(engine.heard.some((h) => h.line.startsWith('fetch'))).toBe(false);
        peer.send('synced');
        await until('served once linked', () => engine.heard.some((h) => h.line === `fetch ${HASH}`));
        link.end();

        // Two copies that share nothing: what was asked early is never fetched.
        const other = new FakeEngine();
        other.before = (client, line) => {
            if (line === 'sync') [...other.clients].find((c) => c.id === client)!.say(['stamped 1.0@ann node lfo ctl.lfo rate=0.5']);
        };
        const [peer2, mine2] = channelPair();
        const refused = new RemoteLink({ door: { url: 'ws://fake', word: 'w' }, channel: mine2, socket: other.connect, self: () => createCorePresenceStore().getState().self, hold: () => false });
        await refused.start();
        peer2.send('hello 1');
        peer2.send(`missing ${HASH}`);
        peer2.send('stamped 9.0@zed node q ctl.lfo');
        peer2.send('synced');
        await until('refused', () => refused.current.status === 'refused');
        await wait(20);
        expect(other.heard.some((h) => h.line.startsWith('fetch'))).toBe(false);
    });

    it('merges a patch edit and a layout edit that share a stamp, either way', async () => {
        // The engine keeps the patch's log and the layout's with clocks of their own.
        const { peer, said, link, toEngine, socket } = await linked(false);
        peer.send('stamped 9.0@bob node a ctl.lfo');
        peer.send('layout stamped 9.0@bob node a place x=1 y=2');
        await until('both merged', () => link.current.received === 2);
        expect(toEngine()).toEqual(expect.arrayContaining(['merge 9.0@bob node a ctl.lfo', 'layout merge 9.0@bob node a place x=1 y=2']));
        socket().say(['layout stamped 9.1@ann node lfo place x=3 y=4']);
        await until('ours sent', () => said.includes('layout stamped 9.1@ann node lfo place x=3 y=4'));
        peer.send('stamped 9.1@ann node b ctl.lfo');
        await until('theirs merged', () => toEngine().includes('merge 9.1@ann node b ctl.lfo'));
        expect(link.current.dropped).toEqual({});
        link.end();
    });

    it('asks for a blob again from the start when its engine refuses the bytes, and stops asking once it took them', async () => {
        const { engine, peer, said, link, toEngine, socket } = await linked();
        const piece = (offset: number, bytes: number[]) => `blob ${HASH} 4 ${offset} ${toBase64(new Uint8Array(bytes))}`;
        socket().say([`missing blob:${HASH}:kick.wav (read by kick.sample)`]);
        await until('asked', () => said.filter((l) => l === `missing ${HASH}`).length === 1);
        // The engine could not keep the bytes (a full disk, say): it lets them go and refuses.
        engine.refuse = (line) => (line.startsWith(`blob ${HASH} 4 2 `) ? 'could not write' : null);
        peer.send(piece(0, [1, 2]));
        peer.send(piece(2, [3, 4]));
        await until('refused and asked again', () => link.current.dropped.refused === 1 && said.filter((l) => l === `missing ${HASH}`).length === 2);
        peer.send(piece(0, [1, 2]));
        peer.send(piece(2, [3, 4]));
        await until('all four pieces said', () => toEngine().filter((l) => l.startsWith(`blob ${HASH}`)).length === 4);
        await wait(20);
        // Taken: no more is asked for or taken.
        peer.send(piece(0, [1, 2]));
        await until('dropped', () => link.current.dropped.blob === 1);
        expect(said.filter((l) => l === `missing ${HASH}`)).toHaveLength(2);
        link.end();
    });

    it('asks for a blob again, a few times, when nothing came of asking', async () => {
        // Their copy may lack it too, and get it later.
        const { said, link, socket } = await linked(true, { askAgainMs: 30 });
        socket().say([`missing blob:${HASH}:kick.wav (read by kick.sample)`]);
        await until('asked each time', () => said.filter((l) => l === `missing ${HASH}`).length === BLOB_ASKS);
        await wait(150);
        expect(said.filter((l) => l === `missing ${HASH}`)).toHaveLength(BLOB_ASKS);
        link.end();
    });

    it('counts an edit of theirs that its engine refused', async () => {
        const { engine, peer, link } = await linked(false);
        engine.refuse = (line) => (line.startsWith('merge ') ? 'the log could not be written' : null);
        peer.send('stamped 3.0@bob node a ctl.lfo');
        await until('counted', () => link.current.dropped.refused === 1);
        expect(link.current.received).toBe(0);
        link.end();
    });

    it('counts an edit of its own that the link cannot carry, instead of losing it quietly', async () => {
        const { said, link, socket } = await linked();
        socket().say(['stamped 4.0@ann 1.0@ann set lfo.label "a\u2028b"', 'stamped 4.1@ann 1.0@ann set lfo.rate 2']);
        await until('the other one sent', () => said.includes('stamped 4.1@ann 1.0@ann set lfo.rate 2'));
        expect(link.current.unsent).toBe(1);
        expect(said.some((l) => l.includes('4.0@ann'))).toBe(false);
        link.end();
    });

    it('says their presence on to its engine marked remote, and says when they leave', async () => {
        const { peer, link, toEngine } = await linked();
        peer.send('here name="Bob" colour=#00ff00 at=1,2 view=- chosen=-');
        await until('said on', () => toEngine().some((l) => l.startsWith('here ')));
        expect(toEngine().find((l) => l.startsWith('here '))).toBe('here name="Bob" colour=#00ff00 remote=yes at=1,2 view=- chosen=-');
        expect(link.current.peerName).toBe('Bob');
        peer.send('bye');
        await until('lost', () => link.current.status === 'lost');
        expect(link.current.detail).toBe('Bob left.');
    });

    it('says the link is lost when the channel closes', async () => {
        const { peer, link } = await linked();
        peer.close();
        await until('lost', () => link.current.status === 'lost');
    });

    it('refuses a peer that links in another version', async () => {
        const engine = new FakeEngine();
        const [peer, mine] = channelPair();
        const link = new RemoteLink({ door: { url: 'ws://fake', word: 'w' }, channel: mine, socket: engine.connect, self: () => createCorePresenceStore().getState().self, hold: () => true });
        await link.start();
        peer.send('hello 2');
        await until('refused', () => link.current.status === 'refused');
        expect(link.current.detail).toContain('version 2');
    });
});

describe('invitations and answers as text', () => {
    const offer = { type: 'offer' as const, sdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\na=candidate:1 1 udp 1 192.168.1.2 5000 typ host\r\n'.repeat(8) };

    it('reads back what it wrote, whatever a chat did to the spaces', async () => {
        const code = await encodeCode('invite', offer);
        expect(code.startsWith('oj-invite-1.')).toBe(true);
        expect(code.length).toBeLessThan(offer.sdp.length);
        const spaced = code.replace(/(.{20})/g, '$1\n  ');
        expect(await decodeCode('invite', spaced)).toEqual(offer);
    });

    it('says what is wrong with a text that is not one', async () => {
        const answer = await encodeCode('answer', { type: 'answer', sdp: 'v=0\r\n' });
        await expect(decodeCode('invite', answer)).rejects.toThrow('This is an answer, not an invitation');
        await expect(decodeCode('answer', await encodeCode('invite', offer))).rejects.toThrow('This is an invitation, not an answer');
        await expect(decodeCode('invite', 'hello')).rejects.toThrow('should start with oj-invite-1.');
        const code = await encodeCode('invite', offer);
        await expect(decodeCode('invite', code.slice(0, -10))).rejects.toThrow('cut short or changed');
        await expect(decodeCode('invite', 'oj-invite-1.' + 'A'.repeat(40_000))).rejects.toThrow('too long');
        // An answer dressed as an offer is refused.
        const dressed = await encodeCode('invite', { type: 'answer', sdp: 'v=0' });
        await expect(decodeCode('invite', dressed)).rejects.toThrow('cut short or changed');
    });
});

describe('the data channel', () => {
    /** Enough of a data channel and its peer connection: events, a buffer, a state. */
    function fakeChannel(buffered = 0) {
        const channel = Object.assign(new EventTarget(), {
            readyState: 'open' as RTCDataChannelState,
            bufferedAmount: buffered,
            bufferedAmountLowThreshold: 0,
            onmessage: null as unknown,
            onclose: null as unknown,
            onopen: null as (() => void) | null,
            send: vi.fn(),
            close: vi.fn(),
        });
        const pc = Object.assign(new EventTarget(), { connectionState: 'new' as RTCPeerConnectionState, close: vi.fn() });
        return { channel, pc };
    }

    it('makes no invitation the other side would refuse as too long', async () => {
        const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
        let noise = '';
        for (let i = 0; i < 60_000; i++) noise += letters[Math.floor(Math.random() * letters.length)];
        await expect(encodeCode('invite', { type: 'offer', sdp: `v=0\r\n${noise}` })).rejects.toThrow('came out too long to paste');
    });

    it('lets a send that waits for room go when this side closes the channel', async () => {
        const { channel, pc } = fakeChannel(64 * 1024 * 1024);
        const wrapped = channelOf(channel as unknown as RTCDataChannel, pc as unknown as RTCPeerConnection);
        const waiting = wrapped.drain().then(() => 'drained');
        wrapped.close();
        const outcome = await Promise.race([waiting, new Promise((resolve) => setTimeout(() => resolve('still waiting'), 100))]);
        expect(outcome).toBe('drained');
    });

    it('gives up the attempt when the channel closes before it opens', async () => {
        const { channel, pc } = fakeChannel();
        const Peer = vi.fn(function () {
            return pc;
        }) as unknown as typeof RTCPeerConnection;
        const link = new RtcLink({ Peer });
        (link as unknown as { wire(c: unknown): void }).wire(channel);
        channel.dispatchEvent(new Event('close'));
        await expect(link.open).rejects.toThrow('closed before it opened');
    });
});

describe('the store of the link', () => {
    afterEach(() => vi.restoreAllMocks());

    /** One attempt at a channel, opened by the test. */
    function fakeAttempt() {
        let open!: (channel: PeerChannel) => void;
        const attempt = {
            open: new Promise<PeerChannel>((resolve) => (open = resolve)),
            invite: vi.fn(async () => 'oj-invite-1.abc'),
            accept: vi.fn(async (answer: string) => {
                if (!answer.startsWith('oj-answer-1.')) throw new Error('This is not an Openjammer answer');
            }),
            join: vi.fn(async () => 'oj-answer-1.xyz'),
            close: vi.fn(),
        };
        return { attempt, open: (channel: PeerChannel) => open(channel) };
    }

    it('invites, takes the answer, links, and leaves', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://fake', word: 'w', socket: engine.connect, reconnect: false });
        await session.connect();
        const store = createCoreRemoteStore(null);
        const { attempt, open } = fakeAttempt();
        const detach = attachCoreRemote(session, { store, presence: createCorePresenceStore(), socket: engine.connect, makeLink: () => attempt, storage: null });
        await store.getState().invite();
        expect(store.getState()).toMatchObject({ status: 'inviting', invitation: 'oj-invite-1.abc' });
        await store.getState().acceptAnswer('nonsense');
        expect(store.getState().detail).toBe('This is not an Openjammer answer');
        await store.getState().acceptAnswer('oj-answer-1.ok');
        const [peer, mine] = channelPair();
        open(mine);
        await until('connecting', () => store.getState().status === 'connecting');
        peer.send('hello 1');
        peer.send('here name="Bob" colour=#00ff00 at=- view=- chosen=-');
        peer.send('synced');
        await until('linked to Bob', () => store.getState().status === 'linked' && store.getState().peerName === 'Bob');
        expect(store.getState().invitation).toBe('');
        store.getState().leave();
        expect(store.getState().status).toBe('off');
        expect(attempt.close).toHaveBeenCalled();
        detach();
        session.close();
    });

    it('goes back to the start, saying why, when a pasted invitation is not one', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://fake', word: 'w', socket: engine.connect, reconnect: false });
        const store = createCoreRemoteStore(null);
        const { attempt } = fakeAttempt();
        attempt.join.mockRejectedValueOnce(new Error('This is not an Openjammer invitation'));
        const detach = attachCoreRemote(session, { store, presence: createCorePresenceStore(), makeLink: () => attempt, storage: null });
        await store.getState().join('hello');
        expect(store.getState()).toMatchObject({ status: 'off', detail: 'This is not an Openjammer invitation' });
        await store.getState().join('oj-invite-1.ok');
        expect(store.getState()).toMatchObject({ status: 'answering', answer: 'oj-answer-1.xyz', detail: null });
        detach();
        expect(store.getState().status).toBe('off');
    });

    it('keeps the setting in this browser, on unless turned off', () => {
        const kept = new Map<string, string>();
        const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
        expect(readRemoteSettings(storage)).toEqual({ holdUnpinnedKinds: true });
        const store = createCoreRemoteStore(storage);
        const session = new CoreSession({ url: 'ws://fake', word: 'w', socket: new FakeEngine().connect, reconnect: false });
        const detach = attachCoreRemote(session, { store, storage });
        store.getState().setHoldUnpinnedKinds(false);
        expect(JSON.parse(kept.get(REMOTE_SETTINGS_KEY)!)).toEqual({ holdUnpinnedKinds: false });
        expect(readRemoteSettings(storage)).toEqual({ holdUnpinnedKinds: false });
        expect(readRemoteSettings({ getItem: () => '{broken' })).toEqual({ holdUnpinnedKinds: true });
        detach();
    });
});
