/**
 * The engine in a page, for real: `oj-web` and the shipped kinds as
 * `bun run build:core-web` stages them in `public/core-web/`, checked
 * against their index, behind the door, with `CoreSession` talking to it over
 * a `MessageChannel` as the page does. Skips (and says so) when nothing is
 * staged; `OJ_REQUIRED=1` makes that an error.
 */

import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CoreSession } from '../../CoreSession';
import { skipWithoutOj } from '../../__tests__/ojBinary';
import { PortSocket } from '../portSocket';
import { loadBundle, type Fetcher } from '../webAssets';
import { bootProject, type ProjectStart } from '../webBoot';
import { WebHub, servePort, snapshotOf, type HubOptions, type WebSound } from '../webDoor';
import { BLOCK, WebEngine } from '../webEngine';
import { logText, readLog, type Stamped } from '../webLog';

const STAGED = join(process.cwd(), 'public', 'core-web');
const skip = skipWithoutOj(existsSync(join(STAGED, 'index.json')), 'the engine for a page: stage it with `bun run build:core-web`');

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

const RATE = 48000;
const SOUND: WebSound = { rate: RATE, running: true, latencyMs: 0, played: 0 };
const sessions: CoreSession[] = [];

afterEach(() => {
    for (const session of sessions.splice(0)) session.close();
});

/** An engine that knows the shipped kinds, with a project brought up as the page brings it up. */
let staged: ReturnType<typeof loadBundle> | null = null;

async function bootEngine(start: ProjectStart | null, peer = 'page-a') {
    // Read and checked once: an engine is made of the same bytes each time.
    const bundle = await (staged ??= loadBundle('staged:/', 'wobble', files));
    const engine = new WebEngine(bundle.engine);
    expect(engine.loadKinds(bundle.kinds)).toEqual([]);
    const booted = bootProject(engine, start ?? { patch: bundle.patch }, peer, RATE);
    return { engine, booted, bundle };
}

/** The example, running, and a session on it; what the door keeps goes to `kept`. */
async function start(begin: ProjectStart | null = null, options: HubOptions = {}): Promise<{ engine: WebEngine; hub: WebHub; session: CoreSession; kept: Stamped[] }> {
    const { engine, booted } = await bootEngine(begin);
    expect(booted.problems).toEqual([]);
    expect(booted.running).toBe(true);
    const kept: Stamped[] = [booted.stamped];
    const hub = new WebHub(engine, 'word', () => SOUND, { keep: (stamped) => kept.push(stamped), ...options });
    const session = new CoreSession({
        url: 'page:',
        word: 'word',
        reconnect: false,
        socket: () => {
            const channel = new MessageChannel();
            servePort(hub, channel.port2 as unknown as Parameters<typeof servePort>[1]);
            return new PortSocket(channel.port1 as unknown as ConstructorParameters<typeof PortSocket>[0]);
        },
    });
    sessions.push(session);
    await session.connect();
    return { engine, hub, session, kept };
}

/** The log a page would have written. */
const logOf = (kept: readonly Stamped[]) => kept.map(logText).join('');

/** The loudest sample of `blocks` blocks. */
function loudest(engine: WebEngine, blocks: number): number {
    let most = 0;
    for (let i = 0; i < blocks; i++) {
        const { samples } = engine.block(BLOCK);
        for (const s of samples) most = Math.max(most, Math.abs(s));
    }
    return most;
}

describe.skipIf(skip)('the engine in a page', () => {
    it('serves the example to a session as a served engine would', async () => {
        const { session } = await start();
        expect([...session.patch.nodes.keys()].sort()).toEqual(['lfo', 'lp', 'osc', 'out', 'sweep']);
        expect(session.kinds.get('audio.saw')?.in.map((p) => p.name)).toContain('level');
        expect(session.kinds.get('audio.saw')?.shipped).toBe(true);
        expect(session.patch.wires.get('lp.cutoff')).toBeDefined();
    });

    it('plays it, and a value change is heard and undone', async () => {
        const { engine, session } = await start();
        expect(loudest(engine, 40)).toBeGreaterThan(0.05);

        const edit = await session.edit(['set osc.level 0']);
        expect(edit.ok).toBe(true);
        expect(session.patch.nodes.get('osc')?.sets.get('level')).toBe('0');
        // What the filter still held dies away: nothing that can be heard is left.
        loudest(engine, 4);
        expect(loudest(engine, 40)).toBeLessThan(1e-6);

        const undo = await session.edit(edit.undo);
        expect(undo.ok).toBe(true);
        expect(session.patch.nodes.get('osc')?.sets.get('level')).toBe('0.4');
        expect(loudest(engine, 40)).toBeGreaterThan(0.05);
    });

    it('refuses an edit that would break the patch, and keeps playing', async () => {
        const { engine, session } = await start();
        const refused = await session.edit(['wire osc.audio -> lp.cutoff']);
        expect(refused.ok).toBe(false);
        expect(refused.reasons.join(' ')).not.toBe('');
        expect(loudest(engine, 20)).toBeGreaterThan(0.05);
    });

    it('tells a watched output as it changes', async () => {
        const { engine, hub, session } = await start();
        const seen: string[] = [];
        session.on('value', (ref, value) => ref === 'lfo.value' && seen.push(value));
        await session.watch('lfo.value');
        for (let i = 0; i < 20; i++) {
            for (let b = 0; b < 40; b++) engine.block(BLOCK);
            hub.tick(40 * BLOCK, RATE);
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(new Set(seen).size).toBeGreaterThan(1);
    });

    it('answers what a page cannot do with a reason', async () => {
        const { session } = await start();
        const answer = await session.request('song');
        expect(answer.ok).toBe(false);
        expect(answer.reasons[0]).toMatch(/does not do 'song' yet/);
    });

    it('keeps every edit in a log that brings the patch and its layout back in a new engine', async () => {
        const { engine, session, kept } = await start();
        expect((await session.edit(['set osc.level 0.1'])).ok).toBe(true);
        expect((await session.edit(['layout node osc place x=300 y=40'])).ok).toBe(true);
        expect((await session.edit(['del sweep'])).ok).toBe(true);
        const was = snapshotOf(engine);

        const again = await bootEngine({ log: readLog(logOf(kept)) }, 'page-b');
        expect(again.booted.problems).toEqual([]);
        expect(again.booted.running).toBe(true);
        expect(snapshotOf(again.engine)).toEqual(was);
        expect(was.layout).toContain('osc place x=300 y=40');
        expect(was.patch).not.toContain('sweep');
    });

    it('opens a project whose last write was cut short anywhere, as it was at some edit', async () => {
        const { session, kept } = await start();
        await session.edit(['set osc.level 0.2']);
        await session.edit(['layout node lp place x=10 y=10']);
        await session.edit(['set lfo.rate 2']);
        const full = new TextEncoder().encode(logOf(kept));
        const whole = readLog(new TextDecoder().decode(full));
        const lines = whole.patch.length + whole.layout.length;
        // At every byte, what is read is whole lines of what was written, from the start.
        const cuts: number[] = [];
        for (let cut = 0; cut <= full.length; cut++) {
            const read = readLog(new TextDecoder().decode(full.slice(0, cut)));
            expect(whole.patch.slice(0, read.patch.length)).toEqual(read.patch);
            expect(whole.layout.slice(0, read.layout.length)).toEqual(read.layout);
            // The engine is tried at each line's end, just after it, and 20 bytes before it.
            if (full[cut] === 10 || full[cut - 1] === 10 || full[cut + 20] === 10) cuts.push(cut);
        }
        const states = new Set<string>();
        for (const cut of cuts) {
            const { engine, booted } = await bootEngine({ log: readLog(new TextDecoder().decode(full.slice(0, cut))) }, 'page-c');
            // Nothing a cut leaves is refused.
            expect(booted.problems).toEqual([]);
            states.add(JSON.stringify(snapshotOf(engine)));
        }
        // Every state read is one the project had: at most one a line, and the empty start.
        expect(states.size).toBeLessThanOrEqual(lines + 1);
        expect(states.size).toBeGreaterThan(3);
    });

    it('goes back to a snapshot as one edit, keeps it, and tells everyone to read the patch again', async () => {
        const { engine, hub, session, kept } = await start();
        const before = snapshotOf(engine);
        await session.edit(['set osc.level 0']);
        await session.edit(['layout node osc place x=500 y=500']);
        let reloaded = 0;
        session.on('reloaded', () => reloaded++);
        expect(hub.restore(before.patch, before.layout)).toBeNull();
        expect(snapshotOf(engine)).toEqual(before);
        await expect.poll(() => reloaded).toBe(1);
        await expect.poll(() => session.patch.nodes.get('osc')?.sets.get('level')).toBe('0.4');
        // The step back is in the log: a new engine reading it is back too.
        const again = await bootEngine({ log: readLog(logOf(kept)) }, 'page-d');
        expect(snapshotOf(again.engine)).toEqual(before);
    });

    it('refuses every edit and every step back in a project open in another tab', async () => {
        const { engine, hub, session, kept } = await start(null, { readOnly: true });
        const was = snapshotOf(engine);
        const edit = await session.edit(['set osc.level 0']);
        expect(edit.ok).toBe(false);
        expect(edit.reasons.join(' ')).toMatch(/read only/);
        expect(hub.restore('', '')).toMatch(/read only/);
        expect(snapshotOf(engine)).toEqual(was);
        expect(kept.slice(1)).toEqual([]);
    });
});
