/**
 * Automation on a real engine: `oj serve` on a patch with a saw through a
 * low-pass filter and a track, muted on the null device, the graph store
 * attached as the page attaches it. A lane of the filter's cutoff drawn on
 * the timeline goes into the song as an `automation` node, one step of undo;
 * switching it Off is another; the engine notes a lane whose input is wired;
 * and `oj render` hears the sweep, and does not hear an Off lane.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Skips without it.
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useArrangementStore } from '../../store/arrangementStore';
import { useHistoryStore } from '../../store/historyStore';
import { descriptorForLane } from '../../song/automation';
import { attachCoreGraph, type CoreGraphBinding } from '../coreGraph';
import { CoreSession } from '../CoreSession';
import { _resetCoreModeForTests } from '../coreSwitch';
import { docFromLines } from '../protocol';
import { readWav } from '../coreSamples';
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

/** How bright a stretch of sound is: the mean of its squared steps from frame to frame. A low-pass filter opening makes it larger. */
function brightness(at: (frame: number) => number, from: number, to: number): number {
    let sum = 0;
    for (let frame = from + 1; frame < to; frame++) sum += (at(frame) - at(frame - 1)) ** 2;
    return sum / (to - from - 1);
}

/** The brightness of each eighth of a second of a render. */
const eighths = (at: (frame: number) => number) => Array.from({ length: 8 }, (_, i) => brightness(at, i * 6000, (i + 1) * 6000));

describe.skipIf(SKIP)('automation on a served patch', () => {
    let dir = '';
    let patchFile = '';
    let engine: ChildProcess | null = null;
    let page: CoreSession;
    let binding: CoreGraphBinding;
    let swept: number[] = [];

    const songFile = () => docFromLines(readFileSync(`${patchFile}.song`, 'utf8').split('\n'));
    const lanes = () => [...songFile().nodes.entries()].filter(([, n]) => n.kind === 'automation').map(([id, n]) => [id, Object.fromEntries(n.sets)] as const);
    const apply = (verb: Parameters<ReturnType<typeof useArrangementStore.getState>['apply']>[0]) => useArrangementStore.getState().apply(verb);
    const cursor = () => useHistoryStore.getState().cursor;

    /** `oj render` of a copy of the patch and its song as they are now, played from the start: the left side of `seconds`. */
    function render(name: string, seconds: number) {
        const copy = join(dir, `render-${name}.oj`);
        writeFileSync(copy, readFileSync(patchFile, 'utf8').replace('autoplay=0', 'autoplay=1'));
        cpSync(`${patchFile}.song`, `${copy}.song`);
        const out = join(dir, `render-${name}.wav`);
        const done = spawnSync(OJ!, ['render', copy, '--seconds', String(seconds), '--out', out], { cwd: dir, env: engineEnv({ OJ_STORE: '' }), encoding: 'utf8' });
        expect(done.status, done.stderr).toBe(0);
        const wav = readWav(new Uint8Array(readFileSync(out)));
        if (typeof wav === 'string') throw new Error(wav);
        expect(wav.rate).toBe(RATE);
        return wav;
    }

    beforeAll(async () => {
        _resetCoreModeForTests(true);
        useArrangementStore.getState().setArrangement(null);
        dir = mkdtempSync(join(tmpdir(), 'oj-automation-'));
        patchFile = join(dir, 'sweep.oj');
        writeFileSync(patchFile, [
            'node clock ctl.transport bpm=120 autoplay=0',
            'node lead timeline.track',
            'node saw audio.saw freq=110 level=0.5',
            'node lp audio.lowpass cutoff=1000',
            'node out audio.out',
            'node ctl ctl.scale',
            'node hp audio.lowpass',
            'wire clock.beat -> lead.clock',
            'wire saw.audio -> lp.audio',
            'wire lp.audio -> out.audio',
            'wire ctl.value -> hp.cutoff',
            '',
        ].join('\n'));
        writeFileSync(`${patchFile}.song`, [
            'node song song name="Sweep" ppq=960',
            'node lead track name="Lead" order=0',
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
        await until('the song', () => useArrangementStore.getState().arrangement?.tracks.length === 1);
        useHistoryStore.getState().clear();
    }, 90_000);

    afterAll(async () => {
        if (page?.status === 'live') await page.request('stop');
        page?.close();
        binding?.detach();
        engine?.kill();
        await wait(200);
        _resetCoreModeForTests(undefined);
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('writes a lane drawn on the timeline into the song, one step of undo, and takes it back', async () => {
        apply({ kind: 'addAutomationLane', trackId: 'lead', index: 0, lane: { id: 'sweep', ref: 'lp.cutoff', param: 0, state: 'Play', interp: 'Linear', points: [{ tick: 0, value: 100 }, { tick: 1920, value: 8000 }] } });
        expect(cursor()).toBe(1);
        // The engine took it: the song it keeps holds the lane.
        await until('the lane in the song', () => lanes().length === 1);
        expect(lanes()).toEqual([['sweep', { track: '"lead"', target: '"lp.cutoff"', interp: '"Linear"', points: '"0:100 1920:8000"' }]]);
        // The lane reads its range from the filter's input on the patch.
        const arr = useArrangementStore.getState().arrangement!;
        expect(descriptorForLane(arr, arr.tracks[0]!.automation![0]!)).toMatchObject({ ref: 'lp.cutoff', min: 20, max: 20000 });
        useArrangementStore.getState().undo();
        await until('the lane gone', () => lanes().length === 0);
        expect(useArrangementStore.getState().arrangement!.tracks[0]!.automation ?? []).toEqual([]);
        useArrangementStore.getState().redo();
        await until('the lane back', () => lanes().length === 1);
        expect(useArrangementStore.getState().arrangement!.tracks[0]!.automation![0]!.points).toHaveLength(2);
    });

    it('moves a point as one step, and the song the engine reads back is the page\'s', async () => {
        const before = cursor();
        apply({ kind: 'setAutomationPoint', laneId: 'sweep', point: { tick: 960, value: 400 } });
        expect(cursor()).toBe(before + 1);
        await until('the point in the song', () => lanes()[0]?.[1].points === '"0:100 960:400 1920:8000"');
        useArrangementStore.getState().undo();
        await until('the point gone', () => lanes()[0]?.[1].points === '"0:100 1920:8000"');
    });

    it('renders the sweep: the filter opens over the second the lane rises', async () => {
        const wav = render('sweep', 1);
        swept = eighths(wav.at);
        // From 100 Hz to 8 kHz over the second (two beats at 120): brighter in every eighth than in the one before, and far brighter at the end.
        for (let i = 1; i < swept.length; i++) expect(swept[i]).toBeGreaterThan(swept[i - 1]!);
        expect(swept[7]).toBeGreaterThan(5 * swept[0]!);
    }, 60_000);

    it('switches the lane Off as one step, and an Off lane gives the filter its own cutoff back', async () => {
        const before = cursor();
        apply({ kind: 'setAutomationLaneState', laneId: 'sweep', state: 'Off' });
        expect(cursor()).toBe(before + 1);
        await until('the lane Off in the song', () => lanes()[0]?.[1].state === '"Off"');
        const wav = render('off', 1);
        const flat = eighths(wav.at);
        // At the patch's 1 kHz all through: as bright at the end as at the start, darker than the open sweep and brighter than its start.
        expect(Math.max(...flat) / Math.min(...flat)).toBeLessThan(1.2);
        expect(swept).toHaveLength(8);
        expect(flat[0]).toBeGreaterThan(swept[0]!);
        expect(flat[7]).toBeLessThan(swept[7]! / 3);
        useArrangementStore.getState().undo();
        await until('the lane playing again', () => lanes()[0] !== undefined && !('state' in lanes()[0]![1]));
    }, 60_000);

    it('says a lane of a wired input is not heard: the wire wins', async () => {
        apply({ kind: 'addAutomationLane', trackId: 'lead', index: 1, lane: { id: 'wired', ref: 'hp.cutoff', param: 0, state: 'Play', points: [{ tick: 0, value: 500 }] } });
        await until('the second lane in the song', () => lanes().length === 2);
        const arr = useArrangementStore.getState().arrangement!;
        const lane = arr.tracks[0]!.automation!.find((l) => l.id === 'wired')!;
        expect(descriptorForLane(arr, lane)?.status).toBe('Wired: the wire wins, so this lane is not heard');
        const check = spawnSync(OJ!, ['check', patchFile], { cwd: dir, env: engineEnv({ OJ_STORE: '' }), encoding: 'utf8' });
        expect(`${check.stdout}${check.stderr}`).toContain('lane wired moves hp.cutoff, which is wired: the wire wins');
        useArrangementStore.getState().undo();
        await until('the second lane gone', () => lanes().length === 1);
    }, 30_000);
});
