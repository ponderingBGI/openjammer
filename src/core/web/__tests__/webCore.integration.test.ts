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
import { WebHub, servePort, type WebSound } from '../webDoor';
import { BLOCK, WebEngine } from '../webEngine';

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

/** The example, running, and a session on it. */
async function start(): Promise<{ engine: WebEngine; hub: WebHub; session: CoreSession }> {
    const bundle = await loadBundle('staged:/', 'wobble', files);
    const engine = new WebEngine(bundle.engine);
    expect(engine.loadKinds(bundle.kinds)).toEqual([]);
    expect(engine.say(`load\n${bundle.patch}`)).toBe('ok');
    expect(engine.say(`run ${RATE}`)).toBe('ok');
    const hub = new WebHub(engine, 'word', () => SOUND);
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
    return { engine, hub, session };
}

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
});
