/**
 * The mixer on a real engine: `oj serve` on a patch with two tracks, muted
 * on the null device, the graph store attached as the page attaches it. One
 * track was made before the mixer was on the core (its voice straight into
 * an output set to half); the other plays a recorded sound. A change of a
 * track's mix goes into the song, one step of undo; the old track gets its
 * strip on the canvas, and its output's volume is carried into the song; a
 * third, also made before, shares a bus with another sound and gets its
 * strip on its own sound, even when its fader moves while another edit of
 * the song is on its way; a fader being dragged is sent as it moves; solo and mute reach the strips'
 * outputs through the track nodes' `muted`; the meters move while the song
 * plays; and `oj render` hears the mix.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Skips without it.
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useArrangementStore } from '../../store/arrangementStore';
import { useHistoryStore } from '../../store/historyStore';
import { registerTimelineLevelWriter } from '../../components/Arrangement/timelineSignalLevels';
import { attachCoreGraph, type CoreGraphBinding } from '../coreGraph';
import { CoreSession } from '../CoreSession';
import { docFromLines } from '../protocol';
import { readWav, writeWav } from '../coreSamples';
import { sha256Hex } from '../coreLive';
import { NodeSocket } from './nodeSocket';
import { OJ, engineEnv, skipWithoutOj } from './ojBinary';
import './kindsRun';

const SKIP = skipWithoutOj();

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

const RATE = 48_000;

describe.skipIf(SKIP)('the mixer on a served patch', () => {
    let dir = '';
    let patchFile = '';
    let engine: ChildProcess | null = null;
    let page: CoreSession;
    let other: CoreSession;
    let binding: CoreGraphBinding;

    const songFile = () => docFromLines(readFileSync(`${patchFile}.song`, 'utf8').split('\n'));
    const trackSets = (id: string) => Object.fromEntries(songFile().nodes.get(id)?.sets ?? []);
    const patchNow = () => docFromLines(readFileSync(patchFile, 'utf8').split('\n'));
    const track = (id: string) => useArrangementStore.getState().arrangement?.tracks.find((t) => t.id === id);
    const apply = (verb: Parameters<ReturnType<typeof useArrangementStore.getState>['apply']>[0]) => useArrangementStore.getState().apply(verb);
    /** Waits until an output says `want`. A watch first says what the last block of sound left, which can be from just before an edit; what changes follows. */
    const heard = async (ref: string, want: string) => {
        if (!other.watched.has(ref)) await other.watch(ref);
        await until(`${ref} at ${want}`, () => other.values.get(ref) === want);
    };

    beforeAll(async () => {
        useArrangementStore.getState().setArrangement(null);
        dir = mkdtempSync(join(tmpdir(), 'oj-mixer-'));
        patchFile = join(dir, 'mixer.oj');
        writeFileSync(patchFile, [
            'node clock ctl.transport bpm=120 autoplay=0',
            'node lead timeline.track',
            'node lead-voice audio.poly',
            'node lead-out audio.out volume=0.5',
            'wire clock.beat -> lead.clock',
            'wire lead.notes -> lead-voice.notes',
            'wire lead-voice.audio -> lead-out.audio',
            'node drums timeline.track',
            'node drums-pan audio.pan',
            'node drums-out audio.out',
            'wire clock.beat -> drums.clock',
            'wire drums.audio -> drums-pan.audio',
            'wire drums-pan.audio -> drums-out.audio',
            'wire drums.gain -> drums-out.volume',
            'wire drums.muted -> drums-out.mute',
            'wire drums.pan -> drums-pan.pan',
            // Keys, made before the mixer too, into a bus beside a hum (silent, so a render hears none of it).
            'node keys timeline.track',
            'node keys-voice audio.poly',
            'node hum audio.sine level=0',
            'node bus audio.mix',
            'node bus-out audio.out volume=0.5',
            'wire clock.beat -> keys.clock',
            'wire keys.notes -> keys-voice.notes',
            'wire keys-voice.audio -> bus.a',
            'wire hum.audio -> bus.b',
            'wire bus.audio -> bus-out.audio',
            '',
        ].join('\n'));
        // Ten seconds of a steady 0.5, kept beside the patch, on the drums for twenty beats.
        const bytes = writeWav([new Float32Array(10 * RATE).fill(0.5)], RATE);
        const hash = await sha256Hex(bytes);
        mkdirSync(`${patchFile}.blobs`, { recursive: true });
        writeFileSync(join(`${patchFile}.blobs`, hash), bytes);
        writeFileSync(`${patchFile}.song`, [
            'node song song name="Mix" ppq=960',
            'node lead track name="Lead" order=0',
            'node drums track name="Drums" order=1',
            'node keys track name="Keys" order=2',
            'node m midi name="Hold" len=19200',
            'node m.n0 note of="m" at=0 len=19200 key=60',
            'node lc clip track="lead" source="m" at=0 len=19200',
            `node s audio name="Steady" sound=blob:${hash}:steady.wav frames=${10 * RATE} rate=${RATE} channels=1`,
            'node dc clip track="drums" source="s" at=0 len=19200',
            '',
        ].join('\n'));
        rmSync(`${patchFile}.ws`, { force: true });
        engine = spawn(OJ!, ['serve', patchFile, '--ws', '127.0.0.1:0', '--device', 'null', '--latency', '40', '--muted'], { cwd: dir, stdio: 'ignore', env: engineEnv({ OJ_STORE: '' }) });
        const [url, word] = await until('the door', () => {
            const text = existsSync(`${patchFile}.ws`) ? readFileSync(`${patchFile}.ws`, 'utf8').trim() : '';
            return text.includes(' ') ? (text.split(/\s+/) as [string, string]) : undefined;
        });
        page = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        binding = attachCoreGraph(page);
        await page.connect();
        await binding.idle();
        other = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        await other.connect();
        await until('the song', () => useArrangementStore.getState().arrangement?.tracks.length === 3);
        useHistoryStore.getState().clear();
    }, 90_000);

    afterAll(async () => {
        if (page?.status === 'live') await page.request('stop');
        other?.close();
        page?.close();
        binding?.detach();
        engine?.kill();
        await wait(200);
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('gives a track made before the mixer its strip on the canvas, and carries its output\'s volume into the song', async () => {
        apply({ kind: 'setTrackPan', trackId: 'lead', pan: -0.5 });
        expect(useHistoryStore.getState().cursor).toBe(1);
        // The strip, on the canvas: the voice through a pan into the output, which the track's mix drives.
        const patch = await until('the strip in the patch', () => {
            const p = patchNow();
            return p.wires.get('lead-out.audio') === 'lead-pan.audio' ? p : undefined;
        });
        expect(patch.wires.get('lead-pan.audio')).toBe('lead-voice.audio');
        expect(patch.wires.get('lead-out.audio')).toBe('lead-pan.audio');
        expect(patch.wires.get('lead-out.mute')).toBe('lead.muted');
        expect(patch.wires.get('lead-pan.pan')).toBe('lead.pan');
        expect(patch.nodes.get('lead-out')!.sets.has('volume')).toBe(false);
        // Its pan, and the half its output was set to, are the song's now.
        await until('the carried gain', () => trackSets('lead').gain === '0.5');
        expect(trackSets('lead').pan).toBe('-0.5');
        await until('the gain in the arrangement', () => track('lead')?.gainDb === -6.02);
        await heard('lead.gain', '0.5');
        await heard('lead.pan', '-0.5');
        // The pan is one step of undo; the carried gain is no step of its own.
        expect(useHistoryStore.getState().cursor).toBe(1);
        useArrangementStore.getState().undo();
        // Undone, the song keeps the gain as it holds it, not as the dB it reads as (0.5000345).
        await until('the pan gone', () => !('pan' in trackSets('lead')));
        expect(trackSets('lead').gain).toBe('0.5');
    });

    it('gives a track on a shared bus its strip on its own sound, though its fader moves while another edit is on its way', async () => {
        const store = useArrangementStore.getState();
        const cursor = useHistoryStore.getState().cursor;
        // A song edit is on its way when the fader moves: the move is held back until it is answered.
        apply({ kind: 'setTrackMute', trackId: 'drums', mute: true });
        store.beginGesture('Adjust track gain');
        store.previewGesture({ kind: 'setTrackGain', trackId: 'keys', gainDb: -12 });
        // Sent once the edit before it is answered, and the strip with it, before the hand is off the fader.
        await until('the gain while dragging', () => trackSets('keys').gain === '0.2511886');
        const patch = await until('the strip on the keys\' own sound', () => {
            const p = patchNow();
            // The last line of the strip: the lines of one edit come one by one.
            return p.wires.get('bus.a') === 'keys-gain.audio' ? p : undefined;
        });
        expect(patch.nodes.get('keys-pan')!.kind).toBe('audio.pan');
        expect(patch.nodes.get('keys-gain')!.kind).toBe('audio.gain');
        // It glides at the output fader's pace, so a change does not click.
        expect(patch.nodes.get('keys-gain')!.sets.get('glide')).toBe('0.01');
        expect(patch.wires.get('keys-pan.audio')).toBe('keys-voice.audio');
        expect(patch.wires.get('keys-gain.audio')).toBe('keys-pan.audio');
        expect(patch.wires.get('keys-gain.gain')).toBe('keys.level');
        expect(patch.wires.get('keys-pan.pan')).toBe('keys.pan');
        // The bus is the hum's too: its output keeps its own volume and mute, and still hears the hum.
        expect(patch.wires.get('bus.b')).toBe('hum.audio');
        expect(patch.wires.get('bus-out.audio')).toBe('bus.audio');
        expect(patch.wires.has('bus-out.volume')).toBe(false);
        expect(patch.wires.has('bus-out.mute')).toBe(false);
        expect(patch.nodes.get('bus-out')!.sets.get('volume')).toBe('0.5');
        // Nothing carried: the bus's volume is not the keys' gain.
        expect(trackSets('keys').gain).toBe('0.2511886');
        await heard('keys.level', '0.2511886');
        store.commitGesture();
        expect(useHistoryStore.getState().cursor).toBe(cursor + 2);
        // Muted, the level the keys' own gain stage is driven by is silence.
        apply({ kind: 'setTrackMute', trackId: 'keys', mute: true });
        await until('the keys silent', () => other.values.get('keys.level') === '0');
        for (let i = 0; i < 3; i++) useArrangementStore.getState().undo();
        await until('as it was', () => !('gain' in trackSets('keys')) && !('mute' in trackSets('keys')) && !('mute' in trackSets('drums')));
    });

    it('sends a fader as it is dragged, and the drag is one step of undo', async () => {
        const store = useArrangementStore.getState();
        const cursor = useHistoryStore.getState().cursor;
        store.beginGesture('Adjust track gain');
        store.previewGesture({ kind: 'setTrackGain', trackId: 'drums', gainDb: -12 });
        // Heard while the hand is still on it.
        await until('the gain while dragging', () => trackSets('drums').gain === '0.2511886');
        store.previewGesture({ kind: 'setTrackGain', trackId: 'drums', gainDb: -6 });
        await until('the gain where it moved', () => trackSets('drums').gain === '0.5011872');
        expect(useHistoryStore.getState().cursor).toBe(cursor);
        store.commitGesture();
        expect(useHistoryStore.getState().cursor).toBe(cursor + 1);
        await heard('drums.gain', '0.5011872');
        useArrangementStore.getState().undo();
        await until('the gain undone', () => !('gain' in trackSets('drums')));
        useArrangementStore.getState().redo();
        await until('the gain redone', () => trackSets('drums').gain === '0.5011872');
    });

    it('leaves the other tracks out on a solo, and a mute wins over a solo', async () => {
        await heard('drums.muted', '0');
        await heard('lead.muted', '0');
        apply({ kind: 'setTrackSolo', trackId: 'lead', solo: true });
        await until('drums left out', () => other.values.get('drums.muted') === '1');
        expect(other.values.get('lead.muted')).toBe('0');
        apply({ kind: 'setTrackSolo', trackId: 'drums', solo: true });
        await until('both heard', () => other.values.get('drums.muted') === '0');
        expect(other.values.get('lead.muted')).toBe('0');
        apply({ kind: 'setTrackMute', trackId: 'lead', mute: true });
        await until('lead muted though soloed', () => other.values.get('lead.muted') === '1');
        expect(trackSets('lead')).toMatchObject({ solo: '1', mute: '1' });
        expect(trackSets('drums')).toMatchObject({ solo: '1' });
        // Three steps, three undos: nothing soloed or muted. Both tracks are
        // heard already after the first undo (both soloed, neither muted), so
        // the song is waited for as the last undo leaves it, then the outputs.
        for (let i = 0; i < 3; i++) useArrangementStore.getState().undo();
        await until('nothing soloed or muted in the song', () => {
            const lead = trackSets('lead');
            const drums = trackSets('drums');
            return !('solo' in lead) && !('mute' in lead) && !('solo' in drums) && !('mute' in drums);
        });
        await until('all heard again', () => other.values.get('lead.muted') === '0' && other.values.get('drums.muted') === '0');
        expect(trackSets('lead').solo).toBeUndefined();
    });

    it('moves the meters while the song plays, after the fader', async () => {
        let drums = 0;
        let lead = 0;
        let master = 0;
        const off = registerTimelineLevelWriter((levels) => {
            drums = levels.get('drums') ?? 0;
            lead = levels.get('lead-voice') ?? 0;
            master = levels.get('__master__') ?? 0;
        });
        try {
            expect((await other.request('transport play')).ok).toBe(true);
            // The steady 0.5 at -6 dB, in the middle of a stereo pan that keeps it whole.
            await until('the drums meter', () => Math.abs(drums - 0.5 * 0.5011872) < 0.01, 15_000);
            await until('the lead meter', () => lead > 0.01, 15_000);
            expect(master).toBeGreaterThanOrEqual(drums);
            apply({ kind: 'setTrackGain', trackId: 'drums', gainDb: 0 });
            await until('the drums meter at unity', () => Math.abs(drums - 0.5) < 0.01, 15_000);
            apply({ kind: 'setTrackMute', trackId: 'drums', mute: true });
            await until('the drums meter silent', () => drums === 0, 15_000);
            useArrangementStore.getState().undo();
            await until('the drums meter back', () => drums > 0.4, 15_000);
        } finally {
            off();
            await other.request('transport stop');
        }
    }, 60_000);

    it('renders the mix: gain, pan, mute', () => {
        // Drums at -6 dB hard left; the lead muted.
        apply({ kind: 'setTrackGain', trackId: 'drums', gainDb: -6 });
        apply({ kind: 'setTrackPan', trackId: 'drums', pan: -1 });
        apply({ kind: 'setTrackMute', trackId: 'lead', mute: true });
        return until('the mix in the song', () => {
            const sets = trackSets('drums');
            return sets.gain === '0.5011872' && sets.pan === '-1' && trackSets('lead').mute === '1';
        }).then(() => {
            const copy = join(dir, 'render.oj');
            writeFileSync(copy, readFileSync(patchFile, 'utf8').replace('autoplay=0', 'autoplay=1'));
            cpSync(`${patchFile}.song`, `${copy}.song`);
            cpSync(`${patchFile}.blobs`, `${copy}.blobs`, { recursive: true });
            const out = join(dir, 'render.wav');
            const done = spawnSync(OJ!, ['render', copy, '--seconds', '1', '--out', out], { cwd: dir, env: engineEnv({ OJ_STORE: '' }), encoding: 'utf8' });
            expect(done.status, done.stderr).toBe(0);
            const bytes = new Uint8Array(readFileSync(out));
            const wav = readWav(bytes);
            if (typeof wav === 'string') throw new Error(wav);
            expect(wav.channels).toBe(2);
            expect(wav.format).toBe(3);
            // The right side, read from the data where the left one is.
            const data = Buffer.from(bytes).indexOf('data') + 8;
            const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            const right = (frame: number) => view.getFloat32(data + (2 * frame + 1) * 4, true);
            // The drums on the left at half, nothing on the right, the muted lead nowhere.
            for (const frame of [12_000, 24_000, 47_000]) {
                expect(wav.at(frame)).toBeCloseTo(0.5 * 0.5011872, 5);
                expect(right(frame)).toBe(0);
            }
        });
    }, 60_000);
});
