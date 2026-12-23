/**
 * Groups in a page: the steps `coreGroups.integration.test.ts` takes on a
 * patch `oj serve` serves, taken on the engine in a page, with the same
 * outcomes. What the project holds is read from its log, by a second engine
 * that merges it as a reload does, so every step is also kept.
 *
 * Skips (and says so) when nothing is staged in `public/core-web/`
 * (`bun run build:core-web`); `OJ_REQUIRED=1` makes that an error.
 */

import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useCanvasNavigationStore } from '../../../store/canvasNavigationStore';
import { useHistoryStore } from '../../../store/historyStore';
import { CoreSession } from '../../CoreSession';
import '../../__tests__/kindsRun';
import { groupsFlow, nestedGroupsFlow, wait, type GroupsHome } from '../../__tests__/groupsFlow';
import { skipWithoutOj } from '../../__tests__/ojBinary';
import { attachCoreGraph, type CoreGraphBinding, type CoreNotice } from '../../coreGraph';
import { _resetCoreModeForTests } from '../../coreSwitch';
import { docFromLines } from '../../protocol';
import { PortSocket } from '../portSocket';
import { loadBundle, type Fetcher, type WebBundle } from '../webAssets';
import { bootProject, type ProjectStart } from '../webBoot';
import { WebHub, servePort, snapshotOf } from '../webDoor';
import { BLOCK, WebEngine } from '../webEngine';
import { logText, readLog, type Stamped } from '../webLog';
import { runRender, type RenderNews } from '../webRenderJob';

const STAGED = join(process.cwd(), 'public', 'core-web');
const SKIP = skipWithoutOj(existsSync(join(STAGED, 'index.json')), 'the engine for a page: stage it with `bun run build:core-web`');
const RATE = 48000;

/** The staged folder, read as the page fetches it. */
const files: Fetcher = {
    async get(url) {
        const bytes = readFileSync(join(STAGED, url.replace(/^staged:\//, '')));
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    },
    async sha256(bytes) {
        return createHash('sha256').update(new Uint8Array(bytes)).digest('hex');
    },
};

let staged: ReturnType<typeof loadBundle> | null = null;
const bundle = () => (staged ??= loadBundle('staged:/', 'wobble', files));

/** An engine that knows the shipped kinds, with a project brought up as the page brings it up. */
function bringUp({ engine: bytes, kinds, patch }: WebBundle, start: ProjectStart | null, peer: string): { engine: WebEngine; stamped: Stamped } {
    const engine = new WebEngine(bytes);
    expect(engine.loadKinds(kinds)).toEqual([]);
    const booted = bootProject(engine, start ?? { patch }, peer, RATE);
    expect(booted.problems).toEqual([]);
    expect(booted.running).toBe(true);
    return { engine, stamped: booted.stamped };
}

const boot = async (start: ProjectStart | null, peer: string) => bringUp(await bundle(), start, peer);

/** A new project in a page, started before a describe: its hub, its session, and its log as text. */
function page() {
    const at = { engine: null as unknown as WebEngine, hub: null as unknown as WebHub, session: null as unknown as CoreSession, log: '' };
    beforeAll(async () => {
        const { engine, stamped } = await boot(null, 'page-a');
        at.log = logText(stamped);
        at.engine = engine;
        at.hub = new WebHub(engine, 'word', () => ({ rate: RATE, running: true, latencyMs: 0, played: 0 }), { keep: (kept) => (at.log += logText(kept)) });
        at.session = new CoreSession({
            url: 'page:',
            word: 'word',
            reconnect: false,
            socket: () => {
                const channel = new MessageChannel();
                servePort(at.hub, channel.port2 as unknown as Parameters<typeof servePort>[1]);
                return new PortSocket(channel.port1 as unknown as ConstructorParameters<typeof PortSocket>[0]);
            },
        });
    }, 60_000);
    afterAll(() => at.session?.close());
    return at;
}

/** A page with the graph store attached, as a home for the shared steps. */
function home(): GroupsHome {
    const at = Object.assign(page(), { binding: null as unknown as CoreGraphBinding });
    const notices: CoreNotice[] = [];
    let built: WebBundle;
    let read = { log: '', engine: null as unknown as WebEngine };
    /** The project as a reload would find it now. */
    const kept = () => {
        if (read.log !== at.log) read = { log: at.log, engine: bringUp(built, { log: readLog(at.log) }, 'page-b').engine };
        return read.engine;
    };
    const settle = async () => {
        await at.binding.idle();
        await wait(20);
        await at.binding.idle();
    };
    beforeAll(async () => {
        _resetCoreModeForTests(true);
        built = await bundle();
        at.binding = attachCoreGraph(at.session);
        at.binding.onNotice((notice) => notices.push(notice));
        useHistoryStore.getState().clear();
        useCanvasNavigationStore.setState({ currentViewNodeId: null });
        await at.session.connect();
        await settle();
    }, 60_000);
    afterAll(() => {
        at.binding?.detach();
        _resetCoreModeForTests(undefined);
    });
    const said = (request: string, word: string) =>
        kept()
            .say(request)
            .split('\n')
            .filter((l) => l.startsWith(`${word} `))
            .map((l) => l.slice(word.length + 1));
    return {
        at,
        notices,
        settle,
        patch: () => docFromLines(said('patch', 'is')),
        layout: () => docFromLines(said('layout', 'at')),
        manifest: (kind) =>
            said('own', 'own')
                .filter((l) => l.startsWith(`${kind} in `) || l.startsWith(`${kind} out `))
                .map((l) => l.slice(kind.length + 1))
                .join('\n'),
        inner: (kind) => docFromLines(said(`inside ${kind}`, 'is')),
        places: (kind) => docFromLines(said(`inside ${kind} layout`, 'at')),
    };
}

describe.skipIf(SKIP)('groups in a page', () => groupsFlow(home()));

describe.skipIf(SKIP)('leads of groups, and groups inside groups, in a page', () => nestedGroupsFlow(home()));

describe.skipIf(SKIP)('a project with a group in a page', () => {
    const at = page();
    beforeAll(() => at.session.connect());
    /** What a new engine makes of a project: the file it renders, loud or silent. */
    const rendered = async (of: { patch: string; song: string; own: string }) => {
        const { engine: bytes, kinds } = await bundle();
        const news: RenderNews[] = [];
        runRender(new WebEngine(bytes), { kinds, ...of, blobs: {}, request: 'render 0.2' }, (said) => news.push(said));
        expect(news.filter((n) => n.type === 'failed')).toEqual([]);
        return Buffer.concat(news.flatMap((n) => (n.type === 'piece' ? [n.bytes] : n.type === 'rendered' ? [n.last] : [])));
    };

    it('says the group is the project’s and the rest came with the page', async () => {
        expect((await at.session.request('group group.1 g osc lp')).ok).toBe(true);
        const kinds = (await at.session.request('kinds')).lines.map((l) => JSON.parse(l.rest) as { id: string; shipped?: boolean });
        expect(kinds.find((k) => k.id === 'group.1')?.shipped).toBeUndefined();
        expect(kinds.filter((k) => !k.shipped).map((k) => k.id)).toEqual(['group.1']);
    });

    it('renders it as the page plays it', async () => {
        const grouped = await rendered(snapshotOf(at.engine));
        const { patch } = await bundle();
        const plain = await rendered({ patch, song: '', own: '' });
        expect(plain.some((byte) => byte !== 0)).toBe(true);
        expect(grouped.equals(plain)).toBe(true);
    });

    it('goes back to a version with what the group held then', async () => {
        const then = snapshotOf(at.engine);
        expect((await at.session.request('inside group.1 set osc.freq 300')).ok).toBe(true);
        expect((await at.session.request('inside group.1 in tone value number default=300 -> osc.freq')).ok).toBe(true);
        expect((await at.session.request('set g.tone 220')).ok).toBe(true);
        const later = snapshotOf(at.engine);
        expect(at.hub.restore(then.patch, then.layout, then.song, then.own)).toBeNull();
        expect(snapshotOf(at.engine)).toEqual(then);
        // And forward again; the log holds both steps.
        expect(at.hub.restore(later.patch, later.layout, later.song, later.own)).toBeNull();
        expect(snapshotOf(at.engine)).toEqual(later);
        const again = await boot({ log: readLog(at.log) }, 'page-c');
        expect(snapshotOf(again.engine)).toEqual(later);
        for (let i = 0; i < 4; i++) again.engine.block(BLOCK);
    });

    it('leaves the groups as they are when a version does not load', () => {
        const now = snapshotOf(at.engine);
        const own = now.own.replaceAll('freq=300', 'freq=100');
        expect(own).not.toBe(now.own);
        const { log } = at;
        // A group the version has and the project does not, too.
        expect(at.hub.restore('node a no.such\n', '', '', `${own}\ngroup.9\ngroup.9 node a audio.saw`)).toMatch(/no\.such/);
        expect(snapshotOf(at.engine)).toEqual(now);
        expect(at.log).toBe(log);
    });

    it('comes back as it was before or after a step back, wherever its write was cut short', async () => {
        const then = snapshotOf(at.engine);
        for (const request of ['unset g.tone', 'inside group.1 remove in tone', 'inside group.1 set osc.freq 150']) {
            expect((await at.session.request(request)).ok).toBe(true);
        }
        const before = { log: at.log, is: snapshotOf(at.engine) };
        expect(at.hub.restore(then.patch, then.layout, then.song, then.own)).toBeNull();
        const step = at.log.slice(before.log.length);
        expect(step.split('\n').length).toBeGreaterThan(5);
        for (const cut of [2, step.indexOf('\n', 2) + 1, step.indexOf('\np ') + 1, step.length - 1]) {
            const torn = await boot({ log: readLog(before.log + step.slice(0, cut)) }, 'page-t');
            expect(snapshotOf(torn.engine)).toEqual(before.is);
        }
        const whole = await boot({ log: readLog(at.log) }, 'page-t');
        expect(snapshotOf(whole.engine)).toEqual(snapshotOf(at.engine));
    });

    it('is read, not changed, in a tab that only reads', async () => {
        const reader = await boot({ log: readLog(at.log) }, 'page-d');
        const lines: string[] = [];
        const door = new WebHub(reader.engine, 'word', () => ({ rate: RATE, running: true, latencyMs: 0, played: 0 }), { readOnly: true }).connect(
            (text) => lines.push(text),
            () => {},
        );
        door.hear('hello oj 1 word');
        for (const request of ['inside group.1 del lp', 'group group.2 h g', 'ungroup g']) {
            lines.length = 0;
            door.hear(request);
            expect(lines).toEqual(['why read only: this project is open in another tab\nrefused']);
        }
        lines.length = 0;
        door.hear('inside group.1');
        expect(lines[0]).toMatch(/^is node osc audio\.saw .*\nok$/s);
    });
});
