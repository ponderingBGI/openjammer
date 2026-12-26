/** Where the versions stand under each other, and what is drawn of them. */

import { expect, it } from 'vitest';
import { Recipe, type Note } from '../../../steps/recipe';
import { headOf, MAIN_Y, treeOf } from '../branches';

const step = (id: number): Note => ({ k: 'step', id, t: id * 1000, says: `Step ${id}`, lines: [`set a.gain ${id}`] });
const read = (...notes: Note[]) => {
    const recipe = new Recipe();
    recipe.add({ k: 'base', t: 0, lines: ['node a audio.gain'] });
    for (const note of notes) recipe.add(note);
    return recipe;
};
const ids = (spots: readonly { id: number }[]) => spots.map(({ id }) => id);

it('has one straight line while there is one version', () => {
    const tree = treeOf(read(step(1), step(2)), false);
    expect(ids(tree.main)).toEqual([0, 1, 2]);
    expect([tree.branches.length, tree.lanes, tree.next]).toEqual([0, 0, null]);
});

it('runs the version one is in straight on, and lets the other leave it where the two went apart', () => {
    const recipe = read(step(1), step(2), step(3), { k: 'strand', id: 2, from: 1, parent: 1, t: 4000 }, step(4), step(5));
    const tree = treeOf(recipe, false);
    expect(ids(tree.main)).toEqual([0, 1, 4, 5]);
    const [branch] = tree.branches;
    expect([branch!.version.id, ids(branch!.spots)]).toEqual([1, [2, 3]]);
    const fork = tree.main.find(({ id }) => id === 1)!;
    expect(branch!.from).toEqual({ x: fork.x + fork.width / 2, y: MAIN_Y });
    expect(branch!.y).toBeGreaterThan(MAIN_Y);
    expect(headOf(1)).toBeLessThan(0);
});

it('shows two others and says how many more there are; one that was put away only when asked for', () => {
    const notes = [step(1), step(2)];
    for (let id = 2; id < 6; id++) notes.push({ k: 'strand', id, from: 1, parent: 1, t: id * 10_000 }, step(id * 10));
    const recipe = read(...notes, { k: 'strand', id: 4, away: true });
    const tree = treeOf(recipe, false);
    expect([recipe.version, tree.branches.length, tree.folded]).toEqual([5, 2, 2]);
    expect(tree.branches.some(({ version }) => version.id === 4)).toBe(false);
    const all = treeOf(recipe, true);
    expect([all.branches.length, all.folded]).toEqual([4, 0]);
    expect(new Set(all.branches.map(({ y }) => y)).size).toBe(4);
});

it('shows where the next change begins another one, while the project stands further back', () => {
    const tree = treeOf(read(step(1), step(2), { k: 'at', id: 1 }), false);
    expect(tree.next!.x).toBeGreaterThan(0);
    expect(tree.lanes).toBe(1);
});
