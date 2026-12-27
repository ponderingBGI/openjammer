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
import { sha256Hex } from '../../coreLive';
import { fetchBlob, readWav, writeWav } from '../../coreSamples';
import { skipWithoutOj } from '../../__tests__/ojBinary';
import { PortSocket } from '../portSocket';
import { loadBundle, loadExample, type Fetcher } from '../webAssets';
import { bootProject, type ProjectStart } from '../webBoot';
import { BlobDesk } from '../webBlobs';
import { WebHub, lackingOf, servePort, snapshotOf, type HubOptions, type WebSound } from '../webDoor';
import { importOldSong, importReportFor } from '../webImportOld';
import { SoundFiles } from '../soundFiles';
import { BLOCK, WebEngine, kindsAnswer } from '../webEngine';
import { engineKinds } from '../webDecode';
import { logText, readLog, type Stamped } from '../webLog';
import { MadeSounds, type MadeSound } from '../webMade';
import { chooseProject } from '../webProjects';
import { memory } from './memoryStorage';
import { TAKE_ASSET } from '../../__tests__/fixtures/old/songFixture';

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

/** Give an engine the sounds of the recorded instruments its patch has, as the page fetches them. */
async function giveShipped(engine: WebEngine): Promise<number> {
    const { sounds } = await staged!;
    const wanted = lackingOf(engine).lacking.filter((hash) => sounds.includes(hash));
    for (const hash of wanted) expect(engine.give(hash, new Uint8Array(await files.get(`staged:/sounds/${hash}`)))).toBe('ok');
    return wanted.length;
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

    it('says its add-ons to a session, and tells it when they change', async () => {
        const { addons: all } = await (staged ??= loadBundle('staged:/', 'wobble', files));
        let kept = '';
        const { session } = await start(null, { addons: { all, get: () => kept, set: (text) => (kept = text) } });
        let changed = 0;
        session.on('addonsChanged', () => changed++);
        const before = await session.addons();
        expect(before.always).toBe(false);
        expect(before.addons).toEqual(all);
        expect(before.addons.filter((a) => a.on).map((a) => a.id)).toEqual(['core', 'timeline']);
        expect(session.kinds.get('audio.saw')?.addon).toBe('synths');
        expect((await session.request('addon add soundfonts')).ok).toBe(true);
        expect((await session.request('addon add clap')).reasons).toEqual(['this add-on needs the desktop app']);
        expect(changed).toBe(1);
        expect((await session.addons()).addons.find((a) => a.id === 'soundfonts')?.on).toBe(true);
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

    it('holds what is too loud below full scale, as a sound card does', async () => {
        const { engine, session } = await start();
        expect(await session.edit(['set osc.level 1', 'node loud audio.gain gain=4', 'wire osc.audio -> loud.audio', 'unwire out.audio', 'wire loud.audio -> out.audio'])).toMatchObject({ ok: true });
        await session.request('here');
        const loud = loudest(engine, 400);
        expect(loud).toBeGreaterThan(0.9);
        expect(loud).toBeLessThanOrEqual(1);
    });

    it('has a new transport running at the `go`, so a loop asked for next is taken', async () => {
        const { session } = await start();
        expect((await session.request('transport transport loop 0 4')).ok).toBe(false);
        // Nothing is played in between, as when both come in one turn of the audio thread.
        const made = session.edit(['node transport ctl.transport', 'layout node transport place x=0 y=0']);
        const looped = made.then(() => session.request('transport transport loop 0 4'));
        expect(await looped).toMatchObject({ ok: true });
    });

    it('goes silent without a click when the last speaker is taken away, and none comes with it when it is back', async () => {
        const { engine, session } = await start();
        const played = () => {
            const { samples, channels } = engine.block(BLOCK)!;
            return Array.from({ length: BLOCK }, (_, at) => (channels ? samples[at * channels]! : 0));
        };
        const sound = Array.from({ length: 100 }, played).flat();
        const step = (of: number[]) => Math.max(...of.slice(1).map((s, at) => Math.abs(s - of[at]!)));
        const plain = step(sound);
        // Taken out where the wave is high.
        while (Math.abs(sound.at(-1)!) < 0.1) sound.push(...played());
        const { undo } = await session.edit(['del out']);
        const first = engine.block(BLOCK)!;
        expect(first.channels).toBe(1);
        const gone = [sound.at(-1)!, ...first.samples, ...Array.from({ length: 40 }, played).flat()];
        expect(step(gone)).toBeLessThan(plain * 2);
        expect(gone.slice(-BLOCK)).toEqual(Array(BLOCK).fill(0));
        await session.edit(undo);
        const back = played();
        expect(Math.abs(back[0]!)).toBeLessThan(0.02);
    });

    it('plays on as before until every line of an edit is in, and does not wait for good', async () => {
        const { engine, hub, session } = await start();
        for (const word of ['hold', 'unwire out.audio']) await session.request(word);
        expect(loudest(engine, 100)).toBeGreaterThan(0.05);
        await session.request('wire osc.audio -> out.audio');
        await session.request('go');
        expect(loudest(engine, 100)).toBeGreaterThan(0.05);
        // One who never says `go` holds it for five seconds.
        for (const word of ['hold', 'unwire out.audio']) await session.request(word);
        hub.tick(4 * RATE, RATE);
        expect(loudest(engine, 100)).toBeGreaterThan(0.05);
        hub.tick(RATE, RATE);
        loudest(engine, 100);
        expect(loudest(engine, 20)).toBe(0);
        // What they change after that is there at their late `go`, for what is asked next.
        await session.request('node late ctl.transport');
        await session.request('go');
        expect(await session.request('transport late loop 0 4')).toMatchObject({ ok: true });
        // Nor does one who left.
        await session.request('wire osc.audio -> out.audio');
        expect(loudest(engine, 100)).toBeGreaterThan(0.05);
        await session.request('hold');
        await session.request('unwire out.audio');
        expect(loudest(engine, 100)).toBeGreaterThan(0.05);
        session.close();
        await new Promise((resolve) => setTimeout(resolve, 20));
        loudest(engine, 100);
        expect(loudest(engine, 20)).toBe(0);
    });

    it('takes in nodes that keep much and read bytes without keeping their memory twice', async () => {
        const { engine, session } = await start();
        const memory = (engine as unknown as { wasm: { memory: WebAssembly.Memory } }).wasm.memory;
        const before = memory.buffer.byteLength;
        // Each convolution keeps 16 MiB in its kind's memory, before the bytes of its impulse.
        for (let i = 0; i < 4; i++) {
            expect((await session.edit([`node hall${i} audio.convolution`])).ok).toBe(true);
            engine.block(BLOCK);
        }
        expect(memory.buffer.byteLength - before).toBeLessThan(4 << 20);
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
        const answer = await session.request('sync');
        expect(answer.ok).toBe(false);
        expect(answer.reasons[0]).toMatch(/does not do 'sync' yet/);
    });

    it('plays a song on a track of the patch, keeps its ops in the log, and a new engine reading it has the song', async () => {
        const { engine, hub, session, kept } = await start();
        expect((await session.edit(['node clock ctl.transport autoplay=0', 'node bass timeline.track', 'wire clock.beat -> bass.clock'])).ok).toBe(true);
        const songs: string[] = [];
        session.on('song', (op) => songs.push(String(op)));
        expect((await session.request('song node song song ppq=960')).ok).toBe(true);
        expect((await session.request('song node bass track name="Bass" gain=0.5')).ok).toBe(true);
        expect((await session.request('song node m midi len=3840')).ok).toBe(true);
        expect((await session.request('song node m.n0 note of="m" at=0 len=960 key=60')).ok).toBe(true);
        expect((await session.request('song node c clip track="bass" source="m" len=3840')).ok).toBe(true);
        // A song that is not one is refused, and changes nothing.
        expect((await session.request('song node x nothing.known')).ok).toBe(false);
        await expect.poll(() => songs.length).toBe(5);
        // The track gives its place in the mix from the song.
        for (let b = 0; b < 4; b++) engine.block(BLOCK);
        const gain = await session.request('watch bass.gain');
        expect(gain.lines.find((l) => l.head === 'value')?.rest).toBe('bass.gain 0.5');
        // The transport plays, and says so; the time is the engine's.
        expect((await session.transport('play', 'clock')).ok).toBe(true);
        for (let b = 0; b < 4; b++) engine.block(BLOCK);
        let status = '';
        session.on('transport', (node, rest) => (status = `${String(node)} ${String(rest)}`));
        hub.tick(RATE, RATE);
        await expect.poll(() => status).toMatch(/^clock clock playing /);
        expect((await session.time())?.rate).toBe(RATE);
        // Kept as ops of the song in the project's log, and read back.
        expect(kept.flatMap((k) => k.song ?? [])).toHaveLength(5);
        const was = snapshotOf(engine);
        expect(was.song).toContain('node c clip track="bass" source="m" len=3840');
        const again = await bootEngine({ log: readLog(logOf(kept)) }, 'page-s');
        expect(again.booted.problems).toEqual([]);
        expect(snapshotOf(again.engine)).toEqual(was);
    });

    it('records the notes played into an armed track, and puts the take in the song, kept', async () => {
        const { engine, session, kept } = await start();
        const patch = ['node clock ctl.transport autoplay=0', 'node keys keys.in', 'node bass timeline.track arm=1', 'wire clock.beat -> bass.clock', 'wire keys.notes -> bass.input'];
        expect((await session.edit(patch)).ok).toBe(true);
        expect((await session.request('song node bass track')).ok).toBe(true);
        // The edit is taken in by the next block.
        engine.block(BLOCK);
        const took: string[] = [];
        session.on('took', (track, clip) => took.push(`${String(track)} ${String(clip)}`));
        expect((await session.request('record on')).ok).toBe(true);
        expect((await session.transport('play', 'clock')).ok).toBe(true);
        for (let b = 0; b < 8; b++) engine.block(BLOCK);
        expect((await session.request('note keys on 60 0.8')).ok).toBe(true);
        for (let b = 0; b < 40; b++) engine.block(BLOCK);
        expect((await session.request('note keys off 60')).ok).toBe(true);
        for (let b = 0; b < 8; b++) engine.block(BLOCK);
        expect((await session.request('record off')).ok).toBe(true);
        await expect.poll(() => took.length).toBe(1);
        expect(took[0]).toMatch(/^bass take\d+-1\.clip$/);
        expect(snapshotOf(engine).song).toMatch(/node take\d+-1\.n0 note /);
        expect(kept.flatMap((k) => k.song ?? []).some((op) => / clip track="bass"/.test(op))).toBe(true);
    });

    it('plays the first note of a large sound, however little of it is there yet', async () => {
        const bytes = writeWav([new Float32Array(20 * RATE).fill(0.5)], RATE);
        const hash = await sha256Hex(bytes);
        const patch = `node keys midi.in\nnode play audio.sampler zone1=blob:${hash}:long.wav\nnode out audio.out\nwire keys.notes -> play.notes\nwire play.audio -> out.audio\n`;
        const { engine, session } = await start({ patch });
        for (let b = 0; b < 4; b++) engine.block(BLOCK);
        expect(engine.give(hash, bytes)).toBe('ok');
        engine.block(BLOCK);
        expect((await session.request('note keys on 60 1')).ok).toBe(true);
        let loudest = 0;
        for (let b = 0; b < 20; b++) for (const sample of engine.block(BLOCK).samples) loudest = Math.max(loudest, Math.abs(sample));
        expect(loudest).toBeGreaterThan(0.05);
    });

    it('hands over a layer of a looper as a file, and another engine plays it from that file', async () => {
        const patch = 'node osc audio.saw freq=333\nnode loop audio.looper dry=0 wet=1\nnode out audio.out\nwire osc.audio -> loop.audio\nwire loop.audio -> out.audio\n';
        const { engine, hub, session } = await start({ patch });
        const heard = (of: WebEngine, blocks: number) => Array.from({ length: blocks }, () => {
            const { samples, channels } = of.block(128);
            return Array.from({ length: 128 }, (_, i) => samples[i * channels]!);
        }).flat();
        // Three pieces and a bit.
        const blocks = 200;
        heard(engine, 4);
        expect((await session.request('take loop 1')).reasons).toEqual(["node 'loop' holds no sound 1"]);
        expect((await session.fire('loop.press')).ok).toBe(true);
        heard(engine, blocks);
        expect((await session.fire('loop.press')).ok).toBe(true);
        const loop = heard(engine, blocks);

        const whole: MadeSound[] = [];
        const made = new MadeSounds(async (sound) => void whole.push(sound));
        const collect = (count: number) => {
            for (let i = 0; i < count; i++) {
                engine.block(128);
                for (let piece = engine.made(); piece; piece = engine.made()) made.take(piece);
            }
        };
        // Asked for twice, it comes once; one taken away on its way does not come.
        expect((await session.request('take loop 1')).ok).toBe(true);
        expect((await session.request('take loop 1')).ok).toBe(true);
        collect(8);
        await expect.poll(() => whole.length).toBe(1);
        expect((await session.request('take loop 1')).ok).toBe(true);
        collect(1);
        await session.fire('loop.drop', 1);
        collect(8);
        expect(whole).toHaveLength(1);
        const { node, held, seconds, bytes } = whole[0]!;
        expect([node, held, seconds]).toEqual(['loop', 1, (blocks * 128) / RATE]);
        const wav = readWav(bytes);
        if (typeof wav === 'string') throw new Error(wav);
        // The loop as it was heard, but for the fades at its seam.
        const worst = loop.reduce((most, sample, i) => (i < 400 || i > loop.length - 400 ? most : Math.max(most, Math.abs(sample - wav.at(i)))), 0);
        expect(worst).toBeLessThan(1e-6);

        const told: unknown[] = [];
        session.on('taken', (...said) => told.push(said));
        const hash = createHash('sha256').update(bytes).digest('hex');
        hub.made({ node, hash, seconds, held });
        await expect.poll(() => told).toEqual([['loop', 1, `blob:${hash}:loop-1.wav`, Number(seconds.toFixed(6))]]);

        const { engine: again } = await bootEngine({ patch: patch.replace('wet=1', `wet=1 layer1=blob:${hash}:loop-1.wav`) });
        expect(again.give(hash, bytes)).toBe('ok');
        expect(Math.max(...heard(again, 40).map(Math.abs))).toBe(0);
        expect(again.say('fire loop.play')).toBe('ok');
        const second = heard(again, blocks);
        expect(second.reduce((most, sample, i) => (i < 400 || i > loop.length - 400 ? most : Math.max(most, Math.abs(sample - loop[i]!))), 0)).toBeLessThan(1e-6);
    });

    it('takes a loop along to another tempo, and its file says how many beats it has', async () => {
        const patch = 'node osc audio.sine freq=220\nnode song ctl.transport map="tempo 0 120; tempo 8 90"\nnode loop audio.looper dry=0 wet=1\nnode out audio.out\nwire osc.audio -> loop.audio\nwire loop.audio -> out.audio\n';
        const { engine, hub, session } = await start({ patch });
        let done = 0;
        const until = (seconds: number) => {
            const from = done;
            for (; done < seconds * RATE; done += 128) engine.block(128);
            hub.tick(done - from, RATE);
        };
        until(0.1);
        await session.fire('loop.record');
        until(2.4);
        await session.fire('loop.stop');
        until(3);
        await session.fire('loop.play');
        await session.watch('loop.loop');
        const seconds = () => Number(session.values.get('loop.loop'));
        until(3.9);
        await expect.poll(seconds).toBeCloseTo(2, 3);
        until(6);
        await expect.poll(seconds).toBeCloseTo((4 * 60) / 90, 3);
        const whole: MadeSound[] = [];
        const made = new MadeSounds(async (sound) => void whole.push(sound));
        expect((await session.request('take loop 1')).ok).toBe(true);
        for (let i = 0; i < 40; i++) {
            engine.block(128);
            for (let piece = engine.made(); piece; piece = engine.made()) made.take(piece);
        }
        await expect.poll(() => whole.length).toBe(1);
        // As it was recorded, not as it is played now.
        const wav = readWav(whole[0]!.bytes);
        if (typeof wav === 'string') throw new Error(wav);
        expect([wav.beats, Math.abs(wav.frames - 2 * RATE) < 200]).toEqual([4, true]);
    });

    it('reads a kept song that does not load whole in requests of many, leaving out only the op it refuses', async () => {
        const bundle = await (staged ??= loadBundle('staged:/', 'wobble', files));
        const engine = new WebEngine(bundle.engine);
        expect(engine.loadKinds(bundle.kinds)).toEqual([]);
        const asked: string[] = [];
        const say = engine.say.bind(engine);
        engine.say = (line: string) => {
            // The song's edits, not the question that reads it back.
            if (line.startsWith('song ')) asked.push(line.slice(0, 12));
            return say(line);
        };
        const notes = Array.from({ length: 5000 }, (_, i) => `node m.n${i} note of="m" at=${i * 10} len=5 key=${40 + (i % 40)}`);
        // An op that no longer applies, in the second request of the two the rest takes.
        notes.splice(4500, 0, 'del gone');
        const song = ['node song song ppq=960', 'node bass track', 'node m midi len=96000', ...notes, 'node c clip track="bass" source="m" len=96000'];
        const booted = bootProject(engine, { patch: bundle.patch, song: song.join('\n') }, 'page-a', RATE);
        expect(booted.problems).toEqual(['1 kept edit of the song could not be read']);
        const held = snapshotOf(engine).song;
        expect(held).toContain('node m.n4999 note');
        expect(held).toContain('node c clip track="bass"');
        // Whole (refused), the first group taken, the second refused and then asked op by op.
        const second = song.length - 4096;
        expect(asked).toHaveLength(1 + 1 + 1 + second);
        expect(asked.slice(0, 3)).toEqual(['song load\nno', 'song ops nod', 'song ops nod']);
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

    it('refuses every edit in a project open in another tab', async () => {
        const { engine, session, kept } = await start(null, { readOnly: true });
        const was = snapshotOf(engine);
        const edit = await session.edit(['set osc.level 0']);
        expect(edit.ok).toBe(false);
        expect(edit.reasons.join(' ')).toMatch(/read only/);
        expect(snapshotOf(engine)).toEqual(was);
        expect(kept.slice(1)).toEqual([]);
    });
});

/** A tenth of a second of a 220 Hz tone, as a WAV. */
function tone(): Uint8Array {
    const samples = new Float32Array(RATE / 10);
    for (let i = 0; i < samples.length; i++) samples[i] = 0.5 * Math.sin((2 * Math.PI * 220 * i) / RATE);
    return writeWav([samples], RATE);
}

/** A project's sounds as the page keeps them, answering the door aside and giving the engine what it lacks. */
async function sounds(engine: () => WebEngine | null) {
    const world = memory();
    const meta = await world.storage.create('Sounds');
    const desk = new BlobDesk(world.storage, meta.id, true, (why) => {
        throw new Error(why);
    });
    await desk.open();
    const give = async (hashes: string[]) => {
        for (const hash of hashes) {
            const bytes = await desk.bytes(hash);
            if (bytes) expect(engine()?.give(hash, bytes)).toBe('ok');
        }
    };
    const options: HubOptions = {
        aside: async (line, context) => (await desk.answer(line, context)) ?? { text: 'why not about blobs\nrefused' },
        lacking: (hashes) => void give(hashes),
    };
    return { world, meta, desk, give, options };
}

describe.skipIf(skip)('the sounds of a project in a page', () => {
    it('keeps a sample sent to the engine, gives it back to a new engine from the log, and fetches it', async () => {
        let current: WebEngine | null = null;
        const kept = await sounds(() => current);
        const { engine, session, kept: log } = await start(null, kept.options);
        current = engine;
        const bytes = tone();
        const hash = await sha256Hex(bytes);
        expect((await session.edit(['node smp audio.sample', `set smp.sample blob:${hash}:tone.wav`])).ok).toBe(true);
        expect((await session.missingBlobs())?.map((m) => m.hash)).toEqual([hash]);
        expect((await session.sendBlob(hash, bytes)).ok).toBe(true);
        expect(await session.missingBlobs()).toEqual([]);
        expect(kept.world.blobsOf(kept.meta.id).get(hash)).toEqual(bytes);
        const listed = await session.blobs();
        expect(listed?.map((b) => [b.hash, b.size, b.where])).toEqual([[hash, bytes.length, 'here']]);
        expect(await fetchBlob(session, hash)).toEqual(bytes);

        // The next time the page opens: a new engine from the log, given what the project holds.
        const again = await bootEngine({ log: readLog(logOf(log)) }, 'page-e');
        expect(again.booted.problems).toEqual([]);
        expect(lackingOf(again.engine).lacking).toEqual([hash]);
        current = again.engine;
        await kept.give(lackingOf(again.engine).lacking);
        expect(lackingOf(again.engine).lacking).toEqual([]);
    });

    it('takes a sample kept for the library, not named by the patch, and lets go of no such one', async () => {
        let current: WebEngine | null = null;
        const kept = await sounds(() => current);
        const { engine, session } = await start(null, kept.options);
        current = engine;
        const bytes = tone();
        const hash = await sha256Hex(bytes);
        expect((await session.keepBlob(hash, bytes)).ok).toBe(true);
        expect(kept.world.blobsOf(kept.meta.id).has(hash)).toBe(true);
        expect((await session.blobs())?.map((b) => b.hash)).toEqual([hash]);
        // Opened again: kept for the library, so not let go though nothing names it.
        const reopened = new BlobDesk(kept.world.storage, kept.meta.id, true, () => {});
        await reopened.open();
        expect(await reopened.collect([])).toEqual([]);
    });

    it('says the kinds before any project opens, as the session reads them once one has', async () => {
        const bundle = await (staged ??= loadBundle('staged:/', 'wobble', files));
        // A worker as the page makes it: it answers with the engine's own words for these kinds (`ojEngineWorker.ts`).
        const worker = (): Worker => {
            const fake = {
                onmessage: null as ((event: MessageEvent) => void) | null,
                onerror: null,
                terminated: false,
                terminate() {
                    fake.terminated = true;
                },
                postMessage(message: { engine: ArrayBuffer; kinds: Parameters<typeof kindsAnswer>[1] }) {
                    queueMicrotask(() => fake.onmessage?.({ data: { type: 'kinds', answer: kindsAnswer(message.engine, message.kinds) } } as MessageEvent));
                },
            };
            return fake as unknown as Worker;
        };
        const before = await engineKinds(bundle.engine, bundle.kinds, worker);
        const { session } = await start();
        expect(before.size).toBeGreaterThan(20);
        expect([...before.keys()].sort()).toEqual([...session.kinds.keys()].sort());
        for (const [id, kind] of session.kinds) expect(before.get(id), id).toEqual(kind);
    });

    it('brings an old arrangement in as the song beside the patch, its take with it, and plays it', async () => {
        const workflow = JSON.parse(readFileSync(join(process.cwd(), 'src/core/__tests__/fixtures/old/two-takes.workflow.json'), 'utf8')) as { nodes: unknown[]; connections: unknown[]; arrangement: unknown };
        const keys: Record<string, string> = {
            'openjammer-emergency-backup': JSON.stringify({ nodes: workflow.nodes, edges: workflow.connections, arrangement: workflow.arrangement, projectName: 'Two takes' }),
        };
        const before = JSON.stringify(keys);
        const { session } = await start();
        const take = tone();
        const asked: string[] = [];
        const world = memory();
        const meta = await importOldSong(world.storage, session.kinds, {
            get: (key) => keys[key] ?? null,
            sample: async () => null,
            sound: async (source) => (asked.push(source.assetId), source.assetId === TAKE_ASSET ? { name: 'take-1.wav', bytes: take } : null),
        });
        expect(JSON.stringify(keys)).toBe(before);
        expect(asked).toEqual([TAKE_ASSET]);
        const hash = await sha256Hex(take);
        expect(world.blobsOf(meta.id).get(hash)).toEqual(take);
        const choice = await chooseProject({ storage: async () => world.storage, example: { name: 'Wobble', patch: '' }, remembered: () => meta.id, remember: () => {}, lock: async () => true });
        const { engine, booted } = await bootEngine(choice.start, 'page-t');
        expect(booted.running).toBe(true);
        const song = snapshotOf(engine).song;
        // Its two tracks, the riff's clips and the take, on tracks of the patch.
        expect(song).toMatch(/ track name="Keys"/);
        expect(song).toMatch(/ track name="Vox"/);
        expect(song).toContain(`sound=blob:${hash}`);
        expect(snapshotOf(engine).patch).toMatch(/ timeline\.track/);
        // Kept from the start: its first lines name the song's ops.
        expect(booted.stamped.song?.length).toBeGreaterThan(5);
        // Its instrument is a recorded one, whose sounds ship with the page.
        expect(await giveShipped(engine)).toBeGreaterThan(0);
        // The take is a sound the song plays: decoded off the audio thread, and given decoded.
        expect(lackingOf(engine).lacking).toEqual([]);
        expect(lackingOf(engine).sounds).toEqual([hash]);
        const decoded = new SoundFiles(await (await staged!).files()).decode(hash, take);
        if ('why' in decoded) throw new Error(decoded.why);
        expect(engine.giveSound(hash, decoded.sound)).toBe('ok');
        expect(lackingOf(engine).sounds).toEqual([]);
    });

    it('brings an old arrangement in whose canvas was empty, as a project with its song', async () => {
        const workflow = JSON.parse(readFileSync(join(process.cwd(), 'src/core/__tests__/fixtures/old/two-takes.workflow.json'), 'utf8')) as { arrangement: unknown };
        const keys: Record<string, string> = {
            'openjammer-emergency-backup': JSON.stringify({ nodes: [], edges: [], arrangement: workflow.arrangement, projectName: 'Two takes' }),
        };
        const { session } = await start();
        const world = memory();
        const tab = new Map<string, string>();
        const store = { getItem: (k: string) => tab.get(k) ?? null, setItem: (k: string, v: string) => void tab.set(k, v), removeItem: (k: string) => void tab.delete(k) };
        const meta = await importOldSong(world.storage, session.kinds, { get: (key) => keys[key] ?? null, sample: async () => null, sound: async () => null, tab: store });
        // Its take's bytes are not here: the project says so when it opens, once.
        expect(importReportFor('another', store)).toBeNull();
        const report = importReportFor(meta.id, store);
        expect(report?.lost.length).toBeGreaterThan(0);
        expect(importReportFor(meta.id, store)).toBeNull();
        const choice = await chooseProject({ storage: async () => world.storage, example: { name: 'Wobble', patch: '' }, remembered: () => meta.id, remember: () => {}, lock: async () => true });
        const { engine, booted } = await bootEngine(choice.start, 'page-u');
        expect(booted.running).toBe(true);
        expect(snapshotOf(engine).song).toMatch(/ track name="Keys"/);
    });

    it('reads a WAV file whose chunk sizes are near 4 GB without stopping', async () => {
        // A page's `usize` is 32 bits: a chunk size near 2^32 must neither wrap the data's end nor the reader's place.
        const wav = (chunks: number[]) => new Uint8Array([...'RIFF'].map((c) => c.charCodeAt(0)).concat([255, 255, 255, 255], [...'WAVE'].map((c) => c.charCodeAt(0)), chunks));
        const id = (name: string) => [...name].map((c) => c.charCodeAt(0));
        const u32 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
        const fmt = [...id('fmt '), ...u32(16), 1, 0, 1, 0, ...u32(48000), ...u32(96000), 2, 0, 16, 0];
        const decoder = new SoundFiles(await (await (staged ??= loadBundle('staged:/', 'wobble', files))).files());
        const long = wav([...fmt, ...id('data'), ...u32(0xffffffff), 0, 64, 0, 192]);
        const read = decoder.decode(await sha256Hex(long), long);
        if ('why' in read) throw new Error(read.why);
        expect(Array.from(read.sound.samples)).toEqual([0.5, -0.5]);
        const junk = wav([...id('JUNK'), ...u32(0xfffffff8)]);
        expect(decoder.decode(await sha256Hex(junk), junk)).toHaveProperty('why');
        // It still decodes after both.
        const take = tone();
        expect(decoder.decode(await sha256Hex(take), take)).toHaveProperty('sound');
    });

    it('brings the old song in as a project whose samples come with it, and opens it running', async () => {
        const old = JSON.parse(readFileSync(join(process.cwd(), 'src/core/__tests__/fixtures/old/everything.project.openjammer'), 'utf8')) as { name: string; graph: { nodes: unknown[]; edges: unknown[] } };
        const keys: Record<string, string> = {
            'openjammer-graph-v2': JSON.stringify({ state: { nodes: old.graph.nodes.map((n) => [(n as { id: string }).id, n]), connections: old.graph.edges.map((e) => [(e as { id: string }).id, e]) }, version: 2 }),
            'openjammer-emergency-backup': JSON.stringify({ nodes: [], edges: [], projectName: 'Everything' }),
        };
        const before = JSON.stringify(keys);
        const { session } = await start();
        const wav = tone();
        const world = memory();
        const meta = await importOldSong(world.storage, session.kinds, { get: (key) => keys[key] ?? null, sample: async () => ({ name: 'tone.wav', bytes: wav }) });
        expect(JSON.stringify(keys)).toBe(before);
        expect(meta.name).toBe('Everything');
        const hash = await sha256Hex(wav);
        expect(world.blobsOf(meta.id).get(hash)).toEqual(wav);

        const choice = await chooseProject({
            storage: async () => world.storage,
            example: { name: 'Wobble', patch: '' },
            remembered: () => meta.id,
            remember: () => {},
            lock: async () => true,
        });
        const { engine, booted } = await bootEngine(choice.start, 'page-f');
        // What the page cannot run (kinds that reach the network, plugins) is said, the rest runs.
        expect(booted.running).toBe(true);
        expect(snapshotOf(engine).patch + snapshotOf(engine).own).toContain(`blob:${hash}`);
        // Its old container is a group again, with what was in it inside, and is kept so.
        expect(booted.problems.filter((p) => p.includes('group'))).toEqual([]);
        expect(snapshotOf(engine).patch).toMatch(/^node \S+ group\.1\b/m);
        expect(snapshotOf(engine).own).toMatch(/^group\.1 node /m);
        expect(booted.stamped.own?.length).toBeGreaterThan(1);
        const desk = new BlobDesk(world.storage, meta.id, true, () => {});
        await desk.open();
        expect(await giveShipped(engine)).toBeGreaterThan(0);
        for (const lacking of lackingOf(engine).lacking) expect(engine.give(lacking, (await desk.bytes(lacking))!)).toBe('ok');
        expect(lackingOf(engine).lacking).toEqual([]);
    });
});

describe.skipIf(skip)('the examples a project can start from', () => {
    it.each(['sampler', 'soundfont'])('%s plays on the page engine with the bytes it came with', async (name) => {
        const example = await loadExample('staged:/', name, files);
        expect(example.blobs.length).toBeGreaterThan(0);
        const { engine, booted } = await bootEngine({ patch: example.patch }, 'page-g');
        expect(booted.problems).toEqual([]);
        expect(booted.running).toBe(true);
        expect(lackingOf(engine).lacking.sort()).toEqual(example.blobs.map((b) => b.hash).sort());
        for (const blob of example.blobs) expect(engine.give(blob.hash, blob.bytes)).toBe('ok');
        expect(lackingOf(engine).lacking).toEqual([]);
        // A second of the step line: notes are played, and heard.
        expect(loudest(engine, Math.ceil(RATE / BLOCK))).toBeGreaterThan(0.01);
    });

    it.each(['beat', 'loop-station', 'lofi'])('%s waits for Play, is heard within two seconds, goes on past its loop and stays under full scale', async (name) => {
        const { patch, layout, song } = await loadExample('staged:/', name, files);
        const { engine, session } = await start({ patch, layout, song });
        await giveShipped(engine);
        expect(lackingOf(engine)).toEqual({ lacking: [], sounds: [], songs: [] });
        const seconds = (n: number) => Math.ceil((n * RATE) / BLOCK);
        // Every card has its place, and each place its node.
        for (const id of session.layout.nodes.keys()) expect(session.patch.nodes.has(id)).toBe(true);
        expect(session.layout.nodes.size).toBeGreaterThan(6);
        expect(loudest(engine, seconds(0.5))).toBeLessThan(1e-4);
        expect((await session.transport('play', 'transport')).ok).toBe(true);
        const first = loudest(engine, seconds(2));
        expect(first).toBeGreaterThan(0.1);
        // -1 dBFS, and as loud after eight bars at its tempo as before.
        const rest = loudest(engine, seconds(26));
        expect(Math.max(first, rest)).toBeLessThan(0.891);
        expect(loudest(engine, seconds(2))).toBeGreaterThan(0.1);
    });

    it('night-train comes whole: with its groups, which are kept as it is made, and its song', async () => {
        const { patch, layout, song, groups } = await loadExample('staged:/', 'night-train', files);
        const { engine, session, kept } = await start({ patch, layout, song, own: groups });
        await giveShipped(engine);
        expect(lackingOf(engine)).toEqual({ lacking: [], sounds: [], songs: [] });
        for (const id of session.layout.nodes.keys()) expect(session.patch.nodes.has(id)).toBe(true);
        const used = [...session.patch.nodes.values()].map(({ kind }) => kind).filter((kind) => kind.startsWith('group.'));
        expect(used).toHaveLength(4);
        for (const kind of used) expect(session.kinds.has(kind)).toBe(true);
        // What it began as is all in its log: opened again from there it has the same groups.
        const again = await bootEngine({ log: kept[0]! });
        expect(again.booted.problems).toEqual([]);
        expect(snapshotOf(again.engine).own.split('\n').sort()).toEqual(snapshotOf(engine).own.split('\n').sort());
        expect((await session.transport('play', 'song')).ok).toBe(true);
        const heard = loudest(engine, Math.ceil((10 * RATE) / BLOCK));
        expect(heard).toBeGreaterThan(0.02);
        expect(heard).toBeLessThan(0.891);
    });
});
