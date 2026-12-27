/**
 * The steps of a project on a real engine: `oj serve` on a patch with a song,
 * muted on the null device, the graph store attached as the page attaches it.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Skips without it.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NodeSocket } from '../../core/__tests__/nodeSocket';
import { OJ, engineEnv, skipWithoutOj } from '../../core/__tests__/ojBinary';
import '../../core/__tests__/kindsRun';
import { attachCoreGraph, type CoreGraphBinding } from '../../core/coreGraph';
import { CoreSession } from '../../core/CoreSession';
import { songEditsSent } from '../../core/coreSongQueue';
import { emptySong } from '../../song/emptySong';
import { useArrangementStore } from '../../store/arrangementStore';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import type { StepKeeper } from '../keeper';
import type { Step } from '../recipe';
import { differs, stateNow } from '../state';
import { useSteps } from '../view';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(what: string, read: () => T | undefined | false | null, ms = 20_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
        const value = read();
        if (value) return value;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await wait(20);
    }
}

describe.skipIf(skipWithoutOj())('the steps of a served patch', () => {
    let dir = '';
    let file = '';
    let engine: ChildProcess;
    let page: CoreSession;
    let binding: CoreGraphBinding;

    const keeper = (): StepKeeper => useSteps.getState().keeper!;
    const shown = () => keeper().recipe.path().filter((step) => !step.quiet);
    const says = () => shown().map((step) => `${step.off ? '- ' : ''}${step.says}`);
    const lastOf = (is: (step: Step) => boolean) => keeper().recipe.path().filter(is).at(-1)!;
    const named = (what: string) => lastOf((step) => step.says === what);
    const value = (ref: string) => page.patch.nodes.get(ref.split('.')[0]!)?.sets.get(ref.split('.')[1]!);
    const edit = async (...lines: string[]) => expect(await binding.applyEdit(() => lines, 'Edit patch')).toMatchObject({ ok: true });
    const history = async (move: 'undo' | 'redo', times = 1) => {
        for (let n = 0; n < times; n++) useHistoryStore.getState()[move]();
        await keeper().idle();
    };
    /** The steps lead to what the engine holds, with nothing left over. */
    const exact = async () => {
        await wait(900);
        await keeper().idle();
        expect(differs(keeper().recipe.now(), stateNow(page), true)).toEqual([]);
    };

    const serve = async (withSteps = true) => {
        rmSync(`${file}.ws`, { force: true });
        engine = spawn(OJ!, ['serve', file, '--ws', '127.0.0.1:0', '--device', 'null', '--latency', '40', '--muted'], { cwd: dir, stdio: 'ignore', env: engineEnv({ OJ_STORE: '' }) });
        const [url, word] = await until('the door', () => {
            const text = existsSync(`${file}.ws`) ? readFileSync(`${file}.ws`, 'utf8').trim() : '';
            return text.includes(' ') ? (text.split(/\s+/) as [string, string]) : undefined;
        });
        page = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        binding = attachCoreGraph(page);
        await page.connect();
        if (!withSteps) return;
        await until('the steps', () => useSteps.getState().keeper);
        await keeper().idle();
    };
    const leave = async () => {
        binding.detach();
        engine.kill('SIGKILL');
        await new Promise((resolve) => engine.once('exit', resolve));
        useHistoryStore.getState().clear();
        useArrangementStore.getState().setArrangement(null);
    };

    beforeAll(async () => {
        useArrangementStore.getState().setArrangement(null);
        dir = mkdtempSync(join(tmpdir(), 'oj-steps-'));
        file = join(dir, 'song.oj');
        writeFileSync(file, [
            'node osc audio.sine freq=220', 'node lp audio.lowpass cutoff=800', 'node out audio.out',
            'wire osc.audio -> lp.audio', 'wire lp.audio -> out.audio', '',
        ].join('\n'));
        await serve();
    }, 60_000);
    afterAll(async () => {
        await leave();
        rmSync(dir, { recursive: true, force: true });
    });

    it('keeps nothing beside a project nobody changed, and every step of one that was', async () => {
        expect(existsSync(`${file}.steps`)).toBe(false);
        await edit('set lp.cutoff 500');
        await edit('node verb audio.reverb mix=0.3', 'unwire out.audio', 'wire lp.audio -> verb.audio', 'wire verb.audio -> out.audio');
        await edit('set osc.freq 330');
        await keeper().idle();
        expect(says()).toEqual(['Change Lowpass cutoff', 'Add Verb', 'Change Osc freq']);
        await exact();
    }, 30_000);

    it('goes back and changes a value there: another version, and the one it left stays as it was', async () => {
        const all = says();
        expect(await keeper().go(named('Change Lowpass cutoff').id)).toBe(true);
        expect(page.patch.nodes.has('verb')).toBe(false);
        expect(value('osc.freq')).toBe('220');
        await edit('set lp.cutoff 900');
        // A card added there takes no name a step of the other version gives.
        expect(await binding.addKind('audio.reverb')).not.toBe('verb');
        await keeper().idle();
        expect([keeper().recipe.version, says().length]).toEqual([2, 3]);
        await exact();
        expect(await keeper().switchTo(1)).toBe(true);
        expect([value('lp.cutoff'), value('osc.freq'), value('verb.mix')]).toEqual(['500', '330', '0.3']);
        expect(page.patch.wires.get('verb.audio')).toBe('lp.audio');
        expect(says()).toEqual(all);
        await exact();
        // Going there was a step of undo like any other.
        await history('undo');
        expect([page.patch.nodes.has('verb'), value('lp.cutoff')]).toEqual([false, '900']);
        await history('redo');
        expect(page.patch.nodes.has('verb')).toBe(true);
        await exact();
    }, 30_000);

    it('keeps what was undone, also when something else was done after', async () => {
        await edit('set osc.freq 440');
        await edit('del verb', 'wire lp.audio -> out.audio');
        await history('undo', 2);
        expect(value('osc.freq')).toBe('330');
        await edit('set lp.cutoff 1200');
        await keeper().idle();
        expect(says().slice(-3)).toEqual(['- Change Osc freq', '- Delete Reverb', 'Change Lowpass cutoff']);
        // The first of them again, without the other.
        const undone = keeper().recipe.path().find((step) => step.off)!;
        expect(await keeper().turn(undone, true)).toBe(true);
        expect([value('osc.freq'), value('lp.cutoff'), page.patch.nodes.has('verb')]).toEqual(['440', '1200', true]);
        await exact();
    }, 30_000);

    it('takes one old step out and leaves the rest', async () => {
        await edit('del verb', 'wire lp.audio -> out.audio');
        await edit('set lp.cutoff 640');
        await keeper().idle();
        expect(await keeper().turn(named('Delete Reverb'), false)).toBe(true);
        expect(page.patch.wires.get('out.audio')).toBe('verb.audio');
        expect(value('lp.cutoff')).toBe('640');
        await exact();
        await history('undo');
        expect(page.patch.nodes.has('verb')).toBe(false);
        expect(named('Delete Reverb').off).toBe(false);
        await history('redo');
        await exact();
    }, 30_000);

    it('takes a card from an earlier moment into today, and nothing else', async () => {
        const then = lastOf((step) => !step.quiet);
        await edit('del verb', 'wire lp.audio -> out.audio');
        await edit('set osc.freq 262');
        await keeper().idle();
        const all = says().length;
        expect(await keeper().bring(then.id, { cards: ['verb'] }, 'Bring back Reverb')).toBe(true);
        await keeper().idle();
        expect([value('osc.freq'), page.patch.wires.get('verb.audio'), page.patch.wires.get('out.audio')]).toEqual(['262', 'lp.audio', 'verb.audio']);
        expect(says().slice(all)).toEqual(['Bring back Reverb']);
        await exact();
        await history('undo', 3);
        expect(value('osc.freq')).toBe('440');
        await exact();
    }, 30_000);

    it('knows the steps of the song', async () => {
        const { apply, setArrangement } = useArrangementStore.getState();
        setArrangement({ ...emptySong('Song'), tracks: [{ id: 'keys', ref: 'keys', name: 'Keys', gain: 1, pan: 0, mute: false, solo: false, clips: [] }] } as never);
        await songEditsSent();
        await keeper().idle();
        const before = says();
        apply({ kind: 'setTrackName', trackId: 'keys', name: 'Bass' });
        await songEditsSent();
        await keeper().idle();
        expect(says().length).toBe(before.length + 1);
        await exact();
        const step = lastOf((one) => !one.quiet);
        expect(await keeper().turn(step, false)).toBe(true);
        await until('the name before', () => useArrangementStore.getState().arrangement?.tracks[0]?.name === 'Keys');
        await exact();
    }, 40_000);

    it('goes across a group being made and changed inside', async () => {
        await edit('group group.1 box lp verb');
        await until('the inside', () => page.insides.has('group.1'));
        await edit('inside group.1 set lp.cutoff 77');
        await keeper().idle();
        // Also the first change in there, right after it was read.
        expect(lastOf((one) => !one.quiet).lines).toEqual(['inside group.1 set lp.cutoff 77']);
        await exact();
        const made = lastOf((one) => one.lines.some((line) => line.startsWith('node box ')));
        const steps = keeper().recipe.path();
        expect(await keeper().go(steps[steps.indexOf(made) - 1]!.id)).toBe(true);
        expect([page.patch.nodes.has('box'), page.patch.nodes.has('lp')]).toEqual([false, true]);
        expect(await keeper().go(null)).toBe(true);
        expect([page.patch.nodes.has('box'), page.patch.nodes.has('lp')]).toEqual([true, false]);
        expect(page.insides.get('group.1')?.patch.nodes.get('lp')?.sets.get('cutoff')).toBe('77');
        await exact();
    }, 30_000);

    it('knows the knob a new group has on its front from the moment it is made', async () => {
        const made = [(await binding.addKind('audio.gain'))!, (await binding.addKind('audio.gain'))!];
        const from = shown().length;
        useGraphStore.getState().selectNodes(made);
        const group = (await binding.groupSelected())!;
        const kind = page.patch.nodes.get(group)!.kind;
        await until('the inside', () => page.insides.has(kind));
        await exact();
        expect([...stateNow(page).insides.get(kind)!.ports.keys()]).toContain(`in ${made[1]}`);
        expect(shown().length).toBe(from + 1);
        await history('undo', 3);
        await until('the group to go', () => !page.patch.nodes.has(group));
        await exact();
    }, 30_000);

    it('has it all after the engine was killed, and undo goes on where it was', async () => {
        await edit('set osc.freq 555');
        await keeper().idle();
        const before = keeper().recipe.steps.map((step) => ({ ...step }));
        await leave();
        await serve();
        expect(keeper().recipe.steps.map((step) => ({ ...step }))).toEqual(before);
        await history('undo');
        expect(value('osc.freq')).toBe('440');
        await exact();
        // What changed the file while nobody watched is a step as well.
        await leave();
        appendFileSync(file, 'set osc.freq 99\n');
        await serve();
        expect(value('osc.freq')).toBe('99');
        expect(keeper().recipe.steps.at(-1)).toMatchObject({ says: 'Change Osc freq', off: false });
        await exact();
    }, 60_000);

    it('does nothing twice that was undone and done again further back', async () => {
        await edit('layout set osc.x 0');
        await edit('set osc.freq 100');
        await edit('set osc.freq 101');
        await keeper().idle();
        const at = lastOf((step) => step.lines.includes('set osc.freq 100')).id;
        expect(await keeper().go(at)).toBe(true);
        await edit('layout set osc.x 100');
        await history('undo', 2);
        await exact();
        await history('redo', 2);
        await exact();
        expect(await keeper().go(null)).toBe(true);
        expect(page.layout.nodes.get('osc')?.sets.get('x')).toBe('100');
        await exact();
        // At once, before what the steps missed is looked for: a card made there stays in its version.
        expect(await keeper().go(at)).toBe(true);
        await edit('node new audio.gain');
        await history('undo', 2);
        await history('redo', 2);
        const { version } = keeper().recipe;
        expect(page.patch.nodes.has('new')).toBe(true);
        expect(await keeper().switchTo(1)).toBe(true);
        expect([page.patch.nodes.has('new'), value('osc.freq')]).toEqual([false, '101']);
        expect(await keeper().turn(lastOf((step) => step.lines.includes('set osc.freq 101')), false)).toBe(true);
        expect(value('osc.freq')).toBe('100');
        expect(await keeper().switchTo(version)).toBe(true);
        expect(page.patch.nodes.has('new')).toBe(true);
        await exact();
    }, 40_000);

    it('gives nothing made further back a name that a waiting step gives', async () => {
        await keeper().idle();
        const at = lastOf((step) => !step.quiet).id;
        const { mintId } = useArrangementStore.getState();
        const clip = mintId('clip');
        await edit(`song node ${clip} midi len=960`);
        await keeper().idle();
        expect(await keeper().go(at)).toBe(true);
        await leave();
        await serve();
        expect(keeper().recipe.at).toBe(at);
        for (let n = 0; n < 40; n++) expect(useArrangementStore.getState().mintId('clip')).not.toBe(clip);
        expect(await keeper().go(null)).toBe(true);
        expect(page.song.nodes.has(clip)).toBe(true);
        await exact();
    }, 60_000);

    it('keeps words in any writing, however long, and a base beside them', async () => {
        const words = 'さくら '.repeat(8000);
        await edit(`node words text.lyrics lyrics="${words}"`);
        await keeper().idle();
        await leave();
        await serve();
        expect(keeper().recipe.begun).toBe(true);
        expect(keeper().recipe.now().patch.nodes.get('words')?.sets.get('lyrics')).toBe(`"${words}"`);
        const last = keeper().recipe.steps.length;
        await exact();
        expect(keeper().recipe.steps.length).toBe(last);
    }, 60_000);

    it('does not undo what somebody else changed since the project was opened', async () => {
        await edit('set osc.freq 300');
        await edit('set osc.freq 301');
        await keeper().idle();
        await leave();
        await serve();
        const other = new CoreSession({ ...page.door(), socket: (at) => new NodeSocket(at), reconnect: false });
        await other.connect();
        // A step the other made is one to see here.
        await other.edit(['set osc.freq 777']);
        await until('the other change', () => value('osc.freq') === '777');
        await history('undo');
        expect(value('osc.freq')).toBe('777');
        await other.edit(['set osc.freq 301']);
        await until('the value again', () => value('osc.freq') === '301');
        await history('undo');
        expect(value('osc.freq')).toBe('300');
        await other.edit(['song node said midi len=960']);
        await wait(900);
        await keeper().idle();
        expect(lastOf((step) => !step.quiet)).toMatchObject({ lines: ['song node said midi len=960'] });
        await exact();
        other.close();
    }, 60_000);

    it('keeps apart what somebody else changed a moment before, and leaves it when the step after it is taken out', async () => {
        const other = new CoreSession({ ...page.door(), socket: (at) => new NodeSocket(at), reconnect: false });
        await other.connect();
        await edit('node low audio.lowpass cutoff=610');
        await keeper().idle();
        const [was, asked] = [says().length, other.edit(['set osc.freq 612'])];
        await until('the other change', () => value('osc.freq') === '612');
        await edit('set low.cutoff 620', 'set out.volume 0.5');
        await asked;
        await keeper().idle();
        expect(says()).toHaveLength(was + 2);
        const mine = lastOf((step) => !step.quiet);
        expect(mine.lines).toEqual(['set out.volume 0.5', 'set low.cutoff 620']);
        // Two values of one step, changed at once: neither takes the other back.
        expect(await Promise.all([keeper().edit(mine, 0, 'set out.volume 0.6'), keeper().edit(mine, 1, 'set low.cutoff 621')])).toEqual([true, true]);
        expect([value('low.cutoff'), value('out.volume')]).toEqual(['621', '0.6']);
        expect(await keeper().turn(mine, false)).toBe(true);
        expect([value('osc.freq'), value('low.cutoff')]).toEqual(['612', '610']);
        await exact();
        other.close();
    }, 40_000);

    it('shows once that another program conducts the tempo, and has the right one at every moment', async () => {
        await edit('set transport.bpm 100');
        await keeper().idle();
        const other = new CoreSession({ ...page.door(), socket: (at) => new NodeSocket(at), reconnect: false });
        await other.connect();
        const conduct = async (bpm: number) => {
            await other.edit([`set transport.bpm ${bpm}`]);
            await until('the tempo', () => value('transport.bpm') === String(bpm));
            await wait(900);
            await keeper().idle();
        };
        const from = shown().length;
        await conduct(110);
        await conduct(111);
        await edit('set out.volume 0.4');
        await keeper().idle();
        const mine = shown().at(-1)!;
        await conduct(112);
        await conduct(113);
        expect(shown().slice(from).map(({ lines }) => lines)).toEqual([['set transport.bpm 110'], ['set out.volume 0.4']]);
        expect(keeper().recipe.after(mine.id).patch.nodes.get('transport')?.sets.get('bpm')).toBe('111');
        await exact();
        // By hand it is a step, and so is the next one from outside.
        await edit('set transport.bpm 90');
        await conduct(114);
        expect(shown().slice(from + 2).map(({ lines }) => lines)).toEqual([['set transport.bpm 90'], ['set transport.bpm 114']]);
        other.close();
        await leave();
        await serve();
        // The tempo from outside, the one by hand, the volume, and all the conducting before it.
        const heard: unknown[] = [];
        for (let n = 0; n < 4; n++) {
            await history('undo');
            heard.push([value('transport.bpm'), value('out.volume')]);
        }
        expect(heard).toEqual([['90', '0.4'], ['113', '0.4'], ['113', undefined], ['100', undefined]]);
        await exact();
    }, 60_000);

    it('gives a new card no name of one that was deleted or undone, so that both can be there', async () => {
        const add = async () => {
            const id = (await binding.addKind('audio.chorus'))!;
            await keeper().idle();
            return id;
        };
        const first = await add();
        await edit(`del ${first}`);
        const second = await add();
        await history('undo');
        const third = await add();
        expect(new Set([first, second, third]).size).toBe(3);
        for (const step of [lastOf((one) => one.lines.includes(`del ${first}`)), lastOf((one) => one.off && one.lines.some((line) => line.startsWith(`node ${second} `)))]) {
            expect(await keeper().turn(step, step.off)).toBe(true);
        }
        expect([first, second, third].map((id) => page.patch.nodes.has(id))).toEqual([true, true, true]);
        await exact();
    }, 40_000);

    it('goes back by the way it came, however quickly it was sent about', async () => {
        const places = [];
        for (const freq of [501, 502, 503]) {
            await edit(`set osc.freq ${freq}`);
            await keeper().idle();
            places.push(lastOf((step) => !step.quiet).id);
        }
        const [one, two] = places as [number, number, number];
        const step = keeper().recipe.step(one)!;
        expect(await Promise.all([keeper().go(two), keeper().go(one), keeper().edit(step, 0, 'set osc.freq 601'), keeper().edit(step, 0, 'set osc.freq 701')])).toEqual([true, true, true, true]);
        expect(value('osc.freq')).toBe('701');
        await history('undo');
        expect([value('osc.freq'), ...keeper().recipe.step(one)!.lines]).toEqual(['601', 'set osc.freq 601']);
        await history('undo', 2);
        expect([value('osc.freq'), keeper().recipe.at]).toEqual(['502', two]);
        await history('undo');
        expect([value('osc.freq'), keeper().recipe.at]).toEqual(['503', null]);
        await exact();
    }, 40_000);

    it('does not undo what somebody else changed inside a group since the project was opened', async () => {
        const inside = () => page.insides.get('group.1')?.patch.nodes.get('lp')?.sets.get('cutoff');
        await edit('inside group.1 set lp.cutoff 88');
        await edit('inside group.1 set lp.cutoff 89');
        await keeper().idle();
        await leave();
        await serve();
        const other = new CoreSession({ ...page.door(), socket: (at) => new NodeSocket(at), reconnect: false });
        await other.connect();
        expect(await other.edit(['inside group.1 set lp.cutoff 55'])).toMatchObject({ ok: true });
        await wait(300);
        await history('undo');
        await other.readInside('group.1');
        expect(other.insides.get('group.1')?.patch.nodes.get('lp')?.sets.get('cutoff')).toBe('55');
        await other.edit(['inside group.1 set lp.cutoff 89']);
        await wait(300);
        await history('undo');
        await until('the inside undone', () => inside() === '88');
        other.close();
    }, 60_000);

    it('opens a project whose steps are broken, or cannot be read at all, as it is', async () => {
        await exact();
        const holds = () => JSON.stringify([...page.patch.nodes].map(([id, { kind, sets }]) => [id, kind, [...sets]]));
        const before = holds();
        const saved = readFileSync(file, 'utf8');
        await leave();
        writeFileSync(`${file}.steps`, Buffer.concat([Buffer.from([0xff, 0xfe, 0x00, 0x0a]), Buffer.from('{"k":"step","id":4,"says":"x","lines":["del osc"]}\n{"k":"st')]));
        await serve();
        expect([holds(), readFileSync(file, 'utf8')]).toEqual([before, saved]);
        // They begin here.
        await edit('set osc.freq 410');
        await keeper().idle();
        expect(says()).toEqual(['Change Osc freq']);
        await leave();
        await serve();
        expect(says()).toEqual(['Change Osc freq']);
        await exact();
        await leave();
        rmSync(`${file}.steps`);
        mkdirSync(`${file}.steps`);
        await serve(false);
        await edit('set osc.freq 411');
        await wait(600);
        expect([value('osc.freq'), useSteps.getState().keeper]).toEqual(['411', null]);
        await history('undo').catch(() => undefined);
        await until('the undo', () => value('osc.freq') === '410');
    }, 60_000);
});
