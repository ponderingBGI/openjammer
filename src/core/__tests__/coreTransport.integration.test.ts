/**
 * The pill's transport and the faces' trigger buttons against a real engine:
 * `oj serve` on a copy of `core/examples/metronome.oj`, muted on the null
 * device, with the graph store attached as the page attaches it. What the pill
 * does goes through the same calls its button, Space and tempo use; what the
 * engine did is read back from a second client, from the transport's watched
 * `playing` and `bpm` outputs, and from the patch file.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Skips without it.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { attachCoreGraph, type CoreGraphBinding } from '../coreGraph';
import { useCoreLive } from '../coreLiveStore';
import { CoreSession } from '../CoreSession';
import { _resetCoreModeForTests } from '../coreSwitch';
import { returnCoreTransport, setCoreTempo, toggleCoreTransport, transportRolling, useCoreTransport } from '../coreTransport';
import { docFromLines } from '../protocol';
import { NodeSocket } from './nodeSocket';

const CORE = join(process.cwd(), 'core');
const OJ = ['target/release/oj', 'target/debug/oj'].map((path) => join(CORE, path)).find((path) => existsSync(path));

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(what: string, read: () => T | undefined | false, ms = 30_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
        const value = read();
        if (value !== undefined && value !== false) return value;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await wait(20);
    }
}

describe.skipIf(!OJ)('the transport and triggers on a served metronome', () => {
    let dir = '';
    let patchFile = '';
    let engine: ChildProcess | null = null;
    let page: CoreSession;
    let other: CoreSession;
    let binding: CoreGraphBinding;

    const bpmInFile = () => docFromLines(readFileSync(patchFile, 'utf8').split('\n')).nodes.get('clock')?.sets.get('bpm');

    beforeAll(async () => {
        _resetCoreModeForTests(true);
        dir = mkdtempSync(join(tmpdir(), 'oj-transportbar-'));
        patchFile = join(dir, 'metronome.oj');
        writeFileSync(patchFile, readFileSync(join(CORE, 'examples/metronome.oj'), 'utf8'));
        engine = spawn(OJ!, ['serve', patchFile, '--ws', '127.0.0.1:0', '--device', 'null', '--latency', '40', '--muted'], { cwd: dir, stdio: 'ignore' });
        const [url, word] = await until('the door', () => {
            const text = existsSync(`${patchFile}.ws`) ? readFileSync(`${patchFile}.ws`, 'utf8').trim() : '';
            return text.includes(' ') ? (text.split(/\s+/) as [string, string]) : undefined;
        });
        page = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        binding = attachCoreGraph(page);
        useHistoryStore.getState().clear();
        await page.connect();
        await binding.idle();
        other = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        await other.connect();
        await other.watch('clock.playing');
        await other.watch('clock.bpm');
    }, 90_000);

    afterAll(async () => {
        if (page?.status === 'live') await page.request('stop');
        other?.close();
        page?.close();
        binding?.detach();
        engine?.kill();
        _resetCoreModeForTests(undefined);
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('plays the transport from its first block, and the pill knows it and its tempo', async () => {
        const view = await until('the transport', () => (useCoreTransport.getState().status ? useCoreTransport.getState() : undefined));
        expect(view.node).toBe('clock');
        expect(view.status).toMatchObject({ state: 'playing', bpm: 96, meter: [3, 4] });
        expect(transportRolling(view)).toBe(true);
        expect(other.values.get('clock.playing')).toBe('1');
        // The metronome's click follows the transport with no wire: drawn so.
        const click = useGraphStore.getState().nodes.get('click')!;
        expect(click.ports.find((port) => port.id === 'click')?.follows).toBe('clock.click');
        expect(useGraphStore.getState().connections.size).toBe(1);
    });

    it('pauses and plays it as the pill and Space do; the first play gives the muted card the patch', async () => {
        await until('the device', () => (useCoreLive.getState().audioKnown ? useCoreLive.getState().audio ?? undefined : undefined));
        expect(useCoreLive.getState().audio?.muted).toBe(true);

        toggleCoreTransport(page);
        expect(transportRolling(useCoreTransport.getState())).toBe(false);
        await until('the other client sees it paused', () => other.values.get('clock.playing') === '0');
        await until('the engine says paused', () => useCoreTransport.getState().status?.state === 'paused' && useCoreTransport.getState().asked === null);
        // A pause leaves the card as it was.
        expect(useCoreLive.getState().audio?.muted).toBe(true);
        const pausedAt = useCoreTransport.getState().status!.position;
        await wait(200);
        expect((await other.transport('', 'clock')).lines[0]!.rest).toContain(`position=${pausedAt.toFixed(6)}`);

        toggleCoreTransport(page);
        await until('the other client sees it play', () => other.values.get('clock.playing') === '1');
        await until('the card plays the patch', () => useCoreLive.getState().audio?.muted === false);
        expect((await other.audio())?.muted).toBe(false);
    });

    it('follows another client that pauses and seeks it', async () => {
        expect((await other.transport('pause', 'clock')).ok).toBe(true);
        await until('the pill shows it paused', () => useCoreTransport.getState().status?.state === 'paused');
        expect((await other.transport('seek 6', 'clock')).ok).toBe(true);
        const seeked = await until('the pill shows the seek', () => (useCoreTransport.getState().status?.position === 6 ? useCoreTransport.getState().status! : undefined));
        // Beat 6 in 3/4 is the first beat of bar 3.
        expect(seeked).toMatchObject({ bar: 3, beat: 1 });
        returnCoreTransport(page);
        await until('back at the start', () => useCoreTransport.getState().status?.position === 0);
        toggleCoreTransport(page);
        await until('playing again', () => other.values.get('clock.playing') === '1');
    });

    it('sets the tempo as an op on the transport: in the file, heard by others, one step of undo', async () => {
        expect(await setCoreTempo(binding, 132)).toBe(true);
        await binding.idle();
        expect(bpmInFile()).toBe('132');
        await until('the other client hears the tempo', () => other.values.get('clock.bpm') === '132');
        await until('the pill shows it', () => useCoreTransport.getState().status?.bpm === 132);
        useHistoryStore.getState().undo();
        await binding.idle();
        expect(bpmInFile()).toBe('96');
        await until('the tempo is back', () => other.values.get('clock.bpm') === '96');
    });

    it('fires trigger inputs: the transport\'s own, and a looper\'s that has no wire', async () => {
        // The transport's pause, fired as its face's button fires it.
        expect((await page.fire('clock.pause')).ok).toBe(true);
        await until('fired pause', () => other.values.get('clock.playing') === '0');
        expect((await page.fire('clock.play')).ok).toBe(true);
        await until('fired play', () => other.values.get('clock.playing') === '1');

        // A looper follows the transport's beat with no wire; record waits for a beat, then records.
        const loop = await binding.addKind('audio.looper', { x: 400, y: 300 });
        expect(loop).toBeTruthy();
        await binding.idle();
        expect(useGraphStore.getState().nodes.get(loop!)!.ports.find((port) => port.id === 'beat')?.follows).toBe('clock.beat');
        await other.watch(`${loop}.state`);
        expect(other.values.get(`${loop}.state`)).toBe('0');
        expect((await page.fire(`${loop}.record`)).ok).toBe(true);
        await until('the looper records on the beat', () => other.values.get(`${loop}.state`) === '2', 10_000);
        // Firing is not editing: nothing went into the file for it.
        expect(readFileSync(patchFile, 'utf8')).not.toContain('record');

        const refused = await page.fire(`${loop}.wet`);
        expect(refused.ok).toBe(false);
        expect(refused.reasons.join(' ')).toContain('not a trigger input');
    });
});
