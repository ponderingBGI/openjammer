/** The versions of a project: what its steps are in each, and what the file says of them to a new and to an older Openjammer. */

import { describe, expect, it } from 'vitest';
import { Recipe, readNotes, writeNotes, type Note } from '../recipe';
import { differs, emptyState, fork, take, type State } from '../state';

const BASE = ['node osc audio.sine freq=220', 'node lp audio.lowpass cutoff=800'];
const same = (a: State, b: State) => expect([...differs(a, b, true), ...differs(b, a, true)]).toEqual([]);
const value = (state: State, ref: string) => state.patch.nodes.get(ref.split('.')[0]!)?.sets.get(ref.split('.')[1]!);

/** A project with its file: what is added goes into both. */
function project() {
    const recipe = new Recipe();
    const lines: string[] = [];
    const add = (...notes: Note[]) => {
        for (const note of notes) {
            recipe.add(note);
            lines.push(...writeNotes([note], lines.length + 1));
        }
    };
    /** A step as the keeper writes it: where later ones wait it begins a version. */
    const step = (...said: string[]) => {
        add(...recipe.branch(1000));
        const id = recipe.nextId;
        add({ k: 'step', id, t: id, says: `step ${id}`, lines: said });
        return id;
    };
    const stand = (version: number, at: number | null = null) => add(...recipe.standing(version, at));
    add({ k: 'base', t: 7, lines: BASE });
    return { recipe, lines, add, step, stand };
}

const read = (lines: readonly string[]) => {
    const recipe = new Recipe();
    for (const note of readNotes(lines).notes) recipe.add(note);
    return recipe;
};

/** The project as an Openjammer from before there were versions reads the file. */
function asBefore(lines: readonly string[]): State {
    const state = emptyState();
    const steps: Array<{ id: number; lines: string[]; off: boolean }> = [];
    let at: number | null = null;
    const place = (id: number) => (id === 0 ? -1 : steps.findIndex((step) => step.id === id));
    const change = (id: number, to: object) => Object.assign(steps[place(id)] ?? {}, to);
    for (const note of readNotes(lines).notes) {
        if (note.k === 'base') for (const line of note.lines) take(state, line);
        if (note.k === 'step') {
            steps.splice(note.after === undefined ? steps.length : place(note.after) + 1, 0, { id: note.id, lines: note.lines, off: false });
            for (const id of note.for ?? []) change(id, { lines: [] });
            if (note.after !== undefined) at = note.id;
        }
        if (note.k === 'off' || note.k === 'on') for (const id of note.ids) change(id, { off: note.k === 'off' });
        if (note.k === 'edit') change(note.id, { lines: note.lines });
        if (note.k === 'at' && (note.id === null || place(note.id) >= 0 || note.id === 0)) at = note.id;
    }
    for (const { lines: said, off } of at === null ? steps : steps.slice(0, place(at) + 1)) if (!off) for (const line of said) take(state, line);
    return state;
}

const ids = (recipe: Recipe, version?: number) => recipe.path(version).map(({ id, off }) => (off ? -id : id));

describe('the versions of a project', () => {
    /** Three steps, back to the first, and another way from there. */
    const forked = () => {
        const made = project();
        made.step('set lp.cutoff 1');
        made.step('set lp.cutoff 2', 'set osc.freq 2');
        made.step('node verb audio.reverb');
        made.stand(1, 1);
        made.step('set lp.cutoff 4');
        return made;
    };

    it('begin with the first change after going back, and leave the other one as it was', () => {
        const made = project();
        for (const n of [1, 2, 3]) made.step(`set lp.cutoff ${n}`);
        const was = made.recipe.after(null);
        made.stand(1, 1);
        // Going back alone begins nothing.
        expect(made.recipe.versions).toHaveLength(1);
        made.stand(1);
        expect(made.recipe.versions).toEqual([{ id: 1, from: null, of: 0, begun: 7, last: 3 }]);
        made.stand(1, 1);
        expect(made.step('set osc.freq 9')).toBe(4);
        const { recipe } = made;
        expect(recipe.versions.slice(1)).toEqual([{ id: 2, from: 1, of: 1, begun: 1000, last: 4 }]);
        expect([recipe.version, recipe.at, ids(recipe), ids(recipe, 1)]).toEqual([2, null, [1, 4], [1, 2, 3]]);
        expect([value(recipe.now(), 'lp.cutoff'), value(recipe.now(), 'osc.freq')]).toEqual(['1', '9']);
        same(recipe.after(null, 1), was);
        // A step made in the other one is seen there.
        expect(value(recipe.after(2), 'lp.cutoff')).toBe('2');
        expect([recipe.versionOf(1), recipe.versionOf(3), recipe.previous(4), recipe.previous(2), recipe.previous(1)]).toEqual([2, 1, 1, 1, 0]);
        expect([recipe.step(3, 2), recipe.has(3), recipe.has(3, 1)]).toEqual([undefined, false, true]);
        expect(recipe.saidAgain(1, 'set lp.cutoff 1')).toBeUndefined();
        expect(recipe.saidAgain(1, 'set lp.cutoff 1', 1)?.id).toBe(2);
    });

    it('say that a step of another one, which an older Openjammer did again in this one, is on', () => {
        const { recipe, stand, add } = forked();
        add({ k: 'off', ids: [4] });
        stand(1);
        const off = () => recipe.steps.find(({ id }) => id === 4)!.off;
        expect(off()).toBe(true);
        add({ k: 'on', ids: [4] });
        expect([off(), ids(recipe)]).toEqual([false, [1, 2, 3, 4]]);
    });

    it('write down these notes', () => {
        expect(readNotes(forked().lines).notes.slice(5)).toEqual([
            { k: 'strand', id: 2, t: 1000, from: 1, parent: 1 },
            { k: 'off', ids: [2, 3], strand: 2 },
            { k: 'at', id: null },
            { k: 'step', id: 4, t: 4, says: 'step 4', lines: ['set lp.cutoff 4'] },
        ]);
        const { lines, stand } = forked();
        stand(1);
        expect(readNotes(lines).notes.slice(9)).toEqual([{ k: 'strand', id: 1 }, { k: 'off', ids: [4], strand: 1 }, { k: 'on', ids: [2, 3], strand: 1 }, { k: 'at', id: null }]);
    });

    it('are gone between, begin from the start and from each other, and none begins where nothing waits', () => {
        const { recipe, step, stand, lines, add } = forked();
        stand(2, 0);
        step('set osc.freq 5');
        stand(2, 1);
        step('set osc.freq 6');
        expect(recipe.versions.map(({ id, from, of }) => [id, from, of])).toEqual([[1, null, 0], [2, 1, 1], [3, 0, 2], [4, 1, 2]]);
        expect([1, 2, 3, 4].map((version) => ids(recipe, version))).toEqual([[1, 2, 3], [1, 4], [5], [1, 6]]);
        for (const version of [1, 3, 2, 4, 1]) {
            stand(version);
            same(recipe.now(), recipe.after(null, version));
            same(asBefore(lines), recipe.now());
        }
        // The later ones were undone all the same: it goes on from there.
        add({ k: 'off', ids: [3] });
        stand(1, 2);
        step('set lp.cutoff 7');
        expect([recipe.version, ids(recipe)]).toEqual([1, [1, 2, -3, 7]]);
    });

    it('have what is undone and changed each for itself', () => {
        const { recipe, add, stand, lines } = forked();
        const other = recipe.after(null, 1);
        add({ k: 'off', ids: [1] }, { k: 'edit', id: 1, lines: ['set osc.freq 77'] });
        expect([ids(recipe), ids(recipe, 1), recipe.step(1)!.off, recipe.step(1, 1)!.off]).toEqual([[-1, 4], [1, 2, 3], true, false]);
        same(recipe.after(null, 1), other);
        stand(1);
        same(recipe.now(), other);
        same(asBefore(lines), other);
        expect([recipe.steps[0]!.off, recipe.steps[0]!.lines]).toEqual([false, ['set lp.cutoff 1']]);
        stand(2);
        add({ k: 'on', ids: [1] });
        expect(value(recipe.now(), 'osc.freq')).toBe('77');
        same(asBefore(lines), recipe.now());
        // Undone before the version began, it is so in both, and done again in one.
        stand(1);
        add({ k: 'off', ids: [2] });
        stand(1, 2);
        const last = recipe.nextId;
        add(...recipe.branch(0), { k: 'step', id: last, t: 0, says: '', lines: [] }, { k: 'on', ids: [2] });
        expect([ids(recipe), ids(recipe, 1)]).toEqual([[1, 2, last], [1, -2, 3]]);
        same(read(lines).now(), recipe.now());
        // A name is the moment's, in every version.
        add({ k: 'name', id: 1, name: 'Verse' });
        expect([1, 2, 3].map((version) => recipe.step(1, version)!.name)).toEqual(['Verse', 'Verse', 'Verse']);
    });

    it('take a step the place of others only where it is', () => {
        const { recipe, add, stand, lines } = forked();
        add({ k: 'step', id: 9, t: 9, says: 'whole', lines: ['set lp.cutoff 9'], for: [1, 4] });
        expect(recipe.path().map((step) => step.lines.length)).toEqual([0, 0, 1]);
        expect(recipe.path(1).map((step) => step.lines.length)).toEqual([1, 2, 1]);
        stand(1);
        same(asBefore(lines), recipe.now());
    });

    it('have names, and are put away', () => {
        const { recipe, add, stand, lines } = forked();
        add({ k: 'strand', id: 2, name: 'Louder' }, { k: 'strand', id: 1, name: 'First' }, { k: 'strand', id: 1, away: true }, { k: 'strand', id: 7, name: 'Nobody' });
        for (const one of [recipe, read(lines)]) {
            expect(one.version).toBe(2);
            expect(one.versions.map(({ name, away }) => [name, away])).toEqual([['First', true], ['Louder', undefined]]);
        }
        // Once the project is in it, it is out again.
        stand(1);
        add({ k: 'strand', id: 2, name: '' });
        expect(recipe.versions.map(({ name, away }) => [name, away])).toEqual([['First', undefined], [undefined, undefined]]);
    });

    it('are as they were once the file is read again, wherever the project stands', () => {
        const { recipe, stand, step, lines } = forked();
        stand(1, 2);
        const again = read(lines);
        expect([again.version, again.at, again.versions, again.steps]).toEqual([1, 2, recipe.versions, recipe.steps]);
        expect([1, 2].map((version) => again.path(version))).toEqual([1, 2].map((version) => recipe.path(version)));
        step('set osc.freq 3');
        expect(read(lines).versions.at(-1)).toMatchObject({ id: 3, from: 2, of: 1 });
        expect(readNotes(lines).next).toBe(lines.length + 1);
    });

    it('are one in a file from before there were any, also where later steps waited', () => {
        const notes: Note[] = [
            { k: 'base', t: 5, lines: BASE },
            { k: 'step', id: 1, t: 1, says: '', lines: ['set lp.cutoff 1'] },
            { k: 'step', id: 2, t: 2, says: '', lines: ['set osc.freq 2'] },
            { k: 'at', id: 1 },
            { k: 'step', id: 3, t: 3, says: '', lines: ['set lp.cutoff 3'], after: 1 },
        ];
        const lines = writeNotes(notes, 1);
        const old = read(lines);
        expect([old.versions, old.version, old.at, ids(old), old.mended()]).toEqual([[{ id: 1, from: null, of: 0, begun: 5, last: 2 }], 1, 3, [1, 3, 2], []]);
        same(old.now(), asBefore(lines));
        // It goes on in a version of its own from there.
        const next = [...old.branch(9), { k: 'step', id: 4, t: 4, says: '', lines: ['set lp.cutoff 4'] } as Note];
        const all = [...lines, ...writeNotes(next, lines.length + 1)];
        const now = read(all);
        expect([ids(now), ids(now, 1)]).toEqual([[1, 3, 4], [1, 3, 2]]);
        same(asBefore(all), now.now());
    });

    it('are left whole by an older Openjammer that goes on with the file', () => {
        const { recipe, lines } = forked();
        const older = (...notes: Note[]) => {
            const all = [...lines, ...writeNotes(notes, lines.length + 1)];
            const now = read(all);
            same(now.now(), asBefore(all));
            same(now.after(null, 1), recipe.after(null, 1));
            return now;
        };
        expect(ids(older({ k: 'step', id: 5, t: 5, says: '', lines: ['set osc.freq 5'] }))).toEqual([1, 4, 5]);
        // Back at a step of the other version, which is off there: a step goes in at that place.
        const back = older({ k: 'at', id: 2 }, { k: 'step', id: 5, t: 5, says: '', lines: ['set lp.cutoff 5'], after: 2 });
        expect([ids(back), back.at]).toEqual([[1, 5, 4], 5]);
        expect(older({ k: 'at', id: 3 }).at).toBe(1);
        // It did one of them again.
        const again = older({ k: 'on', ids: [3] });
        expect([ids(again), again.now().patch.nodes.has('verb'), again.mended()]).toEqual([[1, 3, 4], true, []]);
        // It gave the number of the line about a version to its own: both are read.
        const named = [...lines, JSON.stringify({ k: 'strand', id: 2, name: 'Mine', n: 11 }), JSON.stringify({ k: 'off', ids: [4], n: 11 })];
        expect([read(named).versions[1]!.name, ids(read(named))]).toEqual(['Mine', [1, -4]]);
    });

    it('come through a file cut short at any place, for an older Openjammer too', () => {
        const { stand, step, add, lines } = forked();
        stand(1);
        add({ k: 'off', ids: [2] });
        stand(2, 1);
        step('node other audio.gain');
        for (let length = 1; length <= lines.length; length++) {
            const cut = [...lines.slice(0, length), (lines[length] ?? '').slice(0, 20)];
            const now = read(cut);
            expect(now.at === null || now.has(now.at) || now.at === 0).toBe(true);
            // Nothing that was written is lost, whatever the project is in.
            expect(now.steps.map(({ id }) => id)).toEqual(cut.slice(0, -1).flatMap((line) => (line.includes('"k":"step"') ? [(JSON.parse(line) as { id: number }).id] : [])));
            const whole = [...cut, ...writeNotes(now.mended(), 100)];
            same(asBefore(whole), now.now());
            same(read(whole).now(), now.now());
            expect(read(whole).mended()).toEqual([]);
        }
        // The one line that says a version began is broken: the project is the right one, in the version before.
        const lost = lines.filter((line) => !line.includes('"k":"strand"'));
        same(read(lost).now(), asBefore(lines));
    });

    it('stay what they are through anything that is done, for both', () => {
        let seed = 11;
        const roll = (n: number) => Math.floor(((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * n);
        const { recipe, lines, add, step, stand } = project();
        const tips = new Map<number, State>();
        for (let n = 0; n < 600; n++) {
            const path = recipe.path();
            const some = path[roll(path.length)];
            const versions = recipe.versions.length;
            const what = roll(9);
            if (what < 4 || !some) step([`set osc.freq ${n}`, `set lp.cutoff ${n}`, `node n${n} audio.gain`, `del n${n - roll(9)}`][what] ?? `set osc.freq ${n}`);
            else if (what === 4) stand(recipe.version, roll(4) ? some.id : 0);
            else if (what === 5) stand(1 + roll(versions), null);
            else if (recipe.at === null && what === 6) add({ k: some.off ? 'on' : 'off', ids: [some.id] });
            else if (recipe.at === null && what === 7) add({ k: 'edit', id: some.id, lines: [`set osc.freq -${n}`] });
            for (const [version, tip] of tips) if (version !== recipe.version && n % 10 === 0) same(recipe.after(null, version), tip);
            tips.set(recipe.version, fork(recipe.after(null, recipe.version)));
            if (n % 20) continue;
            same(asBefore(lines), recipe.now());
            const again = read(lines);
            expect([again.version, again.at, again.versions, again.steps]).toEqual([recipe.version, recipe.at, recipe.versions, recipe.steps]);
            for (const { id } of recipe.versions) same(again.after(null, id), recipe.after(null, id));
        }
        expect(recipe.versions.length).toBeGreaterThan(20);
        expect((recipe as unknown as { recent: unknown[] }).recent.length).toBeLessThanOrEqual(4);
    });

    it('are quick to go between in a very long project, and fit in the lines the engine keeps', () => {
        const { recipe, add, stand, step, lines } = project();
        for (let id = 1; id <= 12_000; id++) add({ k: 'step', id, t: id, says: '', lines: [`set osc.freq ${id}`] });
        const began = performance.now();
        for (let n = 0; n < 40; n++) {
            stand(1, 10 + n);
            step(`set lp.cutoff ${n}`);
            expect([value(recipe.now(), 'osc.freq'), value(recipe.now(), 'lp.cutoff')]).toEqual([`${10 + n}`, `${n}`]);
            stand(1);
            expect(value(recipe.now(), 'osc.freq')).toBe('12000');
        }
        const again = read(lines);
        expect(again.versions).toHaveLength(41);
        same(again.now(), recipe.now());
        expect(performance.now() - began).toBeLessThan(10_000);
        expect(Math.max(...lines.map((line) => new TextEncoder().encode(line).length))).toBeLessThan(64 << 10);
        expect(lines.some((line) => line.includes('"k":"off"'))).toBe(true);
        same(asBefore(lines.slice(0, 12_009)), read(lines.slice(0, 12_009)).now());
    }, 30_000);
});
