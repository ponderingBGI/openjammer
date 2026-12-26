/**
 * The keeper and the versions of a project, on the graph binding as the page
 * attaches it and an engine that is only pretended (`fakeEngine.ts`), which
 * keeps the steps as the page's own engine does (`webSteps.ts`).
 */

import { afterEach, describe, expect, it } from 'vitest';
import { closePatch } from '../../core/__tests__/corePatch';
import { FakeEngine } from '../../core/__tests__/fakeEngine';
import { attachCoreGraph, type CoreGraphBinding } from '../../core/coreGraph';
import { CoreSession } from '../../core/CoreSession';
import { WebSteps } from '../../core/web/webSteps';
import { useArrangementStore } from '../../store/arrangementStore';
import { useHistoryStore } from '../../store/historyStore';
import type { StepKeeper } from '../keeper';
import { Recipe, readNotes } from '../recipe';
import { differs, stateNow } from '../state';
import { useSteps } from '../view';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what: string, is: () => unknown): Promise<void> {
    for (let n = 0; n < 500; n++) {
        if (is()) return;
        await wait(5);
    }
    throw new Error(`timed out waiting for ${what}`);
}
/** Longer than the keeper waits for things to be calm. */
const calm = async () => {
    await wait(480);
    await keeper().idle();
};

let engine: FakeEngine;
let page: CoreSession;
let binding: CoreGraphBinding;
/** The file of the steps. */
let file = '';

const keeper = (): StepKeeper => useSteps.getState().keeper!;
const recipe = () => keeper().recipe;
const value = (ref: string) => page.patch.nodes.get(ref.split('.')[0]!)?.sets.get(ref.split('.')[1]!);
const ids = (version?: number) => recipe().path(version).filter(({ quiet }) => !quiet).map(({ id, off }) => (off ? -id : id));
const stands = () => [recipe().version, recipe().at];
const edit = async (...lines: string[]) => {
    expect(await binding.applyEdit(() => lines, 'Edit patch')).toMatchObject({ ok: true });
    await keeper().idle();
};
const history = async (move: 'undo' | 'redo', times = 1) => {
    for (let n = 0; n < times; n++) {
        useHistoryStore.getState()[move]();
        await keeper().idle();
    }
};
const fromFile = () => {
    const read = new Recipe();
    for (const note of readNotes(file.split('\n')).notes) read.add(note);
    return read;
};
/** The steps, and those in the file, lead to what the engine holds. */
const exact = async () => {
    await calm();
    for (const one of [recipe(), fromFile()]) expect(differs(one.now(), stateNow(page), true)).toEqual([]);
    expect(fromFile().versions).toEqual(recipe().versions);
};

async function serve(patch = ['node osc ctl.lfo rate=1', 'node lp ctl.lfo rate=1']) {
    engine = new FakeEngine(patch);
    const steps = new WebSteps(file, null, false);
    engine.reply = (line) => {
        if (!line.startsWith('steps')) return null;
        const answer = steps.answer(line).text!.split('\n');
        if (line.startsWith('steps add ')) file += `${line.slice('steps add '.length)}\n`;
        return answer.slice(0, -1);
    };
    page = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: engine.connect, reconnect: false });
    binding = attachCoreGraph(page);
    await page.connect();
    await until('the steps', () => useSteps.getState().keeper);
    await keeper().idle();
}
const leave = () => {
    binding.detach();
    page.close();
    closePatch();
};
/** Close the project and open it again, with what the engine holds or a patch of its own. */
const reopen = async (patch = [...engine.patch.nodes].map(([id, { kind, sets }]) => `node ${id} ${kind}${[...sets].map(([port, is]) => ` ${port}=${is}`).join('')}`)) => {
    leave();
    await serve(patch);
};

afterEach(() => {
    useArrangementStore.setState({ isRecording: false });
    leave();
    file = '';
});

/** Three steps, back to the first, and another way from there. */
async function forked() {
    await serve();
    await edit('set lp.rate 2');
    await edit('node third ctl.lfo');
    await edit('set osc.rate 3');
    expect(await keeper().go(1)).toBe(true);
    await edit('set lp.rate 4');
}

describe('the versions of a project that is open', () => {
    it('begin with the first change after going back', async () => {
        await forked();
        expect([stands(), ids(), ids(1)]).toEqual([[2, null], [1, 4], [1, 2, 3]]);
        expect([value('lp.rate'), value('osc.rate'), page.patch.nodes.has('third')]).toEqual(['4', '1', false]);
        // It goes on by itself, and nothing goes in anywhere else.
        await edit('set osc.rate 5');
        expect([ids(), ids(1)]).toEqual([[1, 4, 5], [1, 2, 3]]);
        await exact();
    });

    it('leave no trace of going back and changing nothing', async () => {
        await serve();
        for (const n of [2, 3, 4]) await edit(`set lp.rate ${n}`);
        await keeper().go(1);
        await calm();
        await keeper().go(0);
        await keeper().go(null);
        expect([value('lp.rate'), stands(), recipe().versions.length, ids()]).toEqual(['4', [1, null], 1, [1, 2, 3]]);
        expect(file).not.toContain('strand');
        // The last moment is no going back, and neither is one with only undone steps after it.
        await history('undo', 3);
        await history('undo');
        expect(ids()).toEqual([1, 2, -3]);
        expect(await keeper().go(2)).toBe(true);
        expect(stands()).toEqual([1, null]);
        await exact();
    });

    it('are gone between, there and back, each as it was left', async () => {
        await forked();
        expect(await keeper().switchTo(1)).toBe(true);
        expect([value('lp.rate'), value('osc.rate'), page.patch.nodes.has('third'), stands()]).toEqual(['2', '3', true, [1, null]]);
        await exact();
        expect(await keeper().switchTo(2)).toBe(true);
        expect([value('lp.rate'), value('osc.rate'), page.patch.nodes.has('third'), stands()]).toEqual(['4', '1', false, [2, null]]);
        // Going there is one step of undo.
        await history('undo');
        expect([value('osc.rate'), stands()]).toEqual(['3', [1, null]]);
        await history('redo');
        expect([value('osc.rate'), stands()]).toEqual(['1', [2, null]]);
        await exact();
        // A step of the other one is gone to there.
        expect(await keeper().go(2)).toBe(true);
        expect([page.patch.nodes.has('third'), value('osc.rate'), stands()]).toEqual([true, '1', [1, 2]]);
        await history('undo');
        expect(stands()).toEqual([2, null]);
        expect([await keeper().switchTo(9), await keeper().go(99), await keeper().switchTo(2)]).toEqual([false, false, true]);
        await exact();
    });

    it('are undone the way they came: the change, then going back, and all of it again', async () => {
        await forked();
        await history('undo');
        expect([value('lp.rate'), value('osc.rate'), stands(), ids()]).toEqual(['2', '1', [2, null], [1, -4]]);
        await history('undo');
        expect([value('osc.rate'), stands(), ids()]).toEqual(['3', [1, null], [1, 2, 3]]);
        await exact();
        // Further back in the old one, and all the way forward.
        await history('undo');
        expect([value('osc.rate'), ids(), ids(2)]).toEqual(['1', [1, 2, -3], [1, -4]]);
        await history('redo', 3);
        expect([value('lp.rate'), stands(), ids(), ids(1)]).toEqual(['4', [2, null], [1, 4], [1, 2, 3]]);
        await exact();
        await history('undo', 2);
        await history('redo', 2);
        expect([recipe().versions.length, ids()]).toEqual([2, [1, 4]]);
        // Something else after the undo is a step of the old one.
        await history('undo', 2);
        await edit('set osc.rate 8');
        expect([ids(), ids(2)]).toEqual([[1, 2, 3, 5], [1, -4]]);
        await exact();
    });

    it('have a shared step taken out, or changed, in one of them only', async () => {
        await forked();
        const shared = recipe().step(1)!;
        expect(await keeper().turn(shared, false)).toBe(true);
        expect([value('lp.rate'), ids(), ids(1)]).toEqual(['4', [-1, 4], [1, 2, 3]]);
        await keeper().switchTo(1);
        expect([value('lp.rate'), recipe().step(1)!.off]).toEqual(['2', false]);
        expect(await keeper().edit(recipe().step(1)!, 0, 'set lp.rate 7')).toBe(true);
        expect(value('lp.rate')).toBe('7');
        expect([recipe().step(1, 2)!.lines, recipe().step(1)!.lines]).toEqual([['set lp.rate 2'], ['set lp.rate 7']]);
        await exact();
        // One of another version is nothing to take out here.
        expect(await keeper().turn(recipe().step(4)!, false)).toBe(false);
        await history('undo', 3);
        expect([stands(), ids()]).toEqual([[2, null], [1, 4]]);
        await exact();
    });

    it('begin as well with taking a step out, or changing it, where later ones wait', async () => {
        await serve();
        for (const n of [2, 3, 4]) await edit(`set lp.rate ${n}`, `set osc.rate ${n}`);
        await keeper().go(2);
        expect(await keeper().edit(recipe().step(2)!, 1, 'set lp.rate 9')).toBe(true);
        expect([value('lp.rate'), stands(), ids(), ids(1)]).toEqual(['9', [2, null], [1, 2], [1, 2, 3]]);
        expect(recipe().step(2, 1)!.lines).toEqual(['set osc.rate 3', 'set lp.rate 3']);
        await exact();
        await history('undo');
        expect([value('lp.rate'), stands()]).toEqual(['3', [1, 2]]);
        await history('redo');
        expect([value('lp.rate'), stands(), recipe().versions.length]).toEqual(['9', [2, null], 2]);
        await history('undo', 2);
        expect([value('lp.rate'), stands()]).toEqual(['4', [1, null]]);
        await exact();
    });

    it('are there after the project was closed, with the steps of undo, also in the middle of looking back', async () => {
        await forked();
        keeper().nameVersion(2, '  Slower ');
        keeper().putAway(1, true);
        keeper().putAway(2, true);
        await keeper().idle();
        const before = recipe().versions;
        expect(before.map(({ name, away }) => [name, away])).toEqual([[undefined, true], ['Slower', undefined]]);
        await reopen();
        expect([recipe().versions, stands(), ids(), ids(1)]).toEqual([before, [2, null], [1, 4], [1, 2, 3]]);
        // A step they share is undone in this one.
        await history('undo', 2);
        expect([value('lp.rate'), ids(), ids(1)]).toEqual(['1', [-1, -4], [1, 2, 3]]);
        await history('redo', 2);
        // One that was put away is out once the project is in it, and away again by undo.
        await keeper().switchTo(1);
        expect(recipe().versions[0]!.away).toBeUndefined();
        await history('undo');
        expect(recipe().versions[0]!.away).toBe(true);
        await exact();
        await keeper().go(2);
        await keeper().idle();
        await reopen();
        expect(stands()).toEqual([1, 2]);
        await history('undo');
        expect([page.patch.nodes.has('third'), stands(), ids(), ids(1)]).toEqual([false, [3, null], [1, -2], [1, 2, 3]]);
        await history('redo');
        expect([page.patch.nodes.has('third'), stands()]).toEqual([true, [1, 2]]);
        await history('undo');
        expect([stands(), recipe().versions.length]).toEqual([[3, null], 3]);
        await exact();
    });

    it('begin with what somebody else does while the project stands further back, and take nothing of it into the other one', async () => {
        await serve();
        await edit('set lp.rate 2');
        await edit('set osc.rate 3');
        const other = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: engine.connect, reconnect: false });
        await other.connect();
        await keeper().go(1);
        await other.edit(['node theirs ctl.lfo']);
        await calm();
        expect([stands(), ids(), ids(1)]).toEqual([[2, null], [1, 3], [1, 2]]);
        // Both at once: two steps of one version.
        await keeper().switchTo(1);
        await keeper().go(1);
        await Promise.all([other.edit(['set osc.rate 6']), edit('set lp.rate 7')]);
        await calm();
        expect([recipe().version, recipe().versions.length, ids().length, ids(1), ids(2)]).toEqual([3, 3, 3, [1, 2], [1, 3]]);
        expect([value('osc.rate'), value('lp.rate'), page.patch.nodes.has('theirs')]).toEqual(['6', '7', false]);
        await exact();
        other.close();
    });

    it('take something from another one', async () => {
        await forked();
        expect(await keeper().bring(3, { cards: ['third'] }, 'Bring back Lfo', 1)).toBe(true);
        await keeper().idle();
        expect([page.patch.nodes.has('third'), value('lp.rate'), stands(), ids(1)]).toEqual([true, '4', [2, null], [1, 2, 3]]);
        // As it was in the version asked for.
        expect(await keeper().bring(1, { cards: ['lp'] }, 'Bring back Lfo', 2)).toBe(true);
        expect(value('lp.rate')).toBe('2');
        await exact();
    });

    it('are not gone between while the song records, or by a page that only looks', async () => {
        await forked();
        useArrangementStore.setState({ isRecording: true });
        expect([await keeper().switchTo(1), await keeper().go(1)]).toEqual([false, false]);
        expect([stands(), value('lp.rate')]).toEqual([[2, null], '4']);
        useArrangementStore.setState({ isRecording: false });
        await wait(620);
        (keeper() as unknown as { log: { pen: boolean } }).log.pen = false;
        expect(await keeper().switchTo(1)).toBe(false);
        keeper().nameVersion(1, 'x');
        expect([stands(), recipe().versions[0]!.name]).toEqual([[2, null], undefined]);
    });

    it('do not begin when the engine goes before it has the change', async () => {
        await serve();
        for (const n of [2, 3, 4]) await edit(`set lp.rate ${n}`);
        await keeper().go(2);
        const { versions, steps } = recipe();
        engine.before = (_client, line) => { if (line.startsWith('set ') || line.startsWith('ops ')) page.close(); };
        expect(await keeper().turn(recipe().step(2)!, false)).toBe(false);
        expect([recipe().versions, recipe().steps, stands()]).toEqual([versions, steps, [1, 2]]);
        expect(file).not.toContain('strand');
    });

    it('come through a crash: what the file did not get is a step, and an older Openjammer finds its way', async () => {
        await forked();
        const [whole, holds] = [file, ['node osc ctl.lfo rate=1', 'node lp ctl.lfo rate=4']];
        const from = whole.split('\n').findIndex((line) => line.includes('"k":"strand"'));
        for (let count = from; count < whole.split('\n').length; count++) {
            file = `${whole.split('\n').slice(0, count).join('\n')}\n`;
            await reopen(holds);
            expect(value('lp.rate')).toBe('4');
            // Before the line that begins the version, or after it: it is there, and the first one is whole.
            expect([recipe().versions.length, ids(1), ids()]).toEqual([2, [1, 2, 3], [1, 4]]);
            expect(recipe().mended()).toEqual([]);
            await exact();
        }
    }, 20_000);

    it('do not begin with what the app does by itself, which goes with leaving, or into the one that begins', async () => {
        await serve();
        for (const n of [2, 3]) await edit(`set lp.rate ${n}`);
        const alone = (line: string) => binding.applyEdit(() => [line], 'Play', { aside: true });
        await keeper().go(1);
        await alone('set osc.rate 8');
        await calm();
        expect([stands(), recipe().steps.length]).toEqual([[1, 1], 2]);
        await keeper().go(null);
        expect([value('osc.rate'), recipe().steps.length]).toEqual(['1', 2]);
        await keeper().go(1);
        await alone('set osc.rate 9');
        await calm();
        await edit('set lp.rate 5');
        expect(recipe().path().map(({ quiet, lines }) => [quiet, lines])).toEqual([[false, ['set lp.rate 2']], [true, ['set osc.rate 9']], [false, ['set lp.rate 5']]]);
        expect(ids(1)).toEqual([1, 2]);
        await exact();
        // A sound that was just played is one to keep; one that is known already is not new.
        await keeper().switchTo(1);
        await keeper().go(1);
        await alone(`set osc.layer blob:${'ab'.repeat(32)}:take`);
        await calm();
        expect(recipe().version).toBe(3);
        await edit('set lp.rate 6');
        await keeper().go(recipe().path().at(-2)!.id);
        await alone(`set lp.layer blob:${'ab'.repeat(32)}:take`);
        await calm();
        expect(recipe().versions).toHaveLength(3);
    }, 20_000);
});
