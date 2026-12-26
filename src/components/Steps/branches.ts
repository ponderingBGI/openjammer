/**
 * The versions of the project as they branch off each other: the one the
 * project is in runs straight along the top, each other one leaves it where
 * the two went apart and runs on below.
 */

import type { Recipe, Version } from '../../steps/recipe';
import { about, spotsOf, TICK, wide, type Spot } from './spots';

/** How high the line of the version the project is in is, and each one under it. */
export const MAIN = 60;
export const LANE = 34;
/** Where the line runs in the first. */
export const MAIN_Y = 37;
/** So many others are drawn until somebody asks for all. */
const SHOWN = 2;
const SIDE_TILE = 26;
const GAP = 4;
/** From the middle of the step it leaves to its own first one. */
const BEND = 40;

export interface Placed extends Spot {
    version: number;
    /** The middle of it. */
    y: number;
    side: boolean;
}

export interface Branch {
    version: Version;
    y: number;
    /** Where it leaves another one. */
    from: { x: number; y: number };
    /** Behind its last step, where its name stands. */
    end: number;
    spots: Placed[];
}

export interface Tree {
    main: Placed[];
    branches: Branch[];
    /** Where the next change begins another one, while the project stands further back. */
    next: { x: number; y: number } | null;
    /** The others there are, and are not drawn. */
    folded: number;
    width: number;
    lanes: number;
}

export const versionName = ({ id, name }: Pick<Version, 'id' | 'name'>): string => name ?? `Version ${id}`;

/** The step a name on the line stands for: the last one of that version. Steps count from 0 up, so these go down. */
export const headOf = (version: number) => -version;

/** How many steps two versions have in common, from the first on. */
function common(a: readonly number[], b: readonly number[]): number {
    let count = 0;
    while (count < a.length && a[count] === b[count]) count += 1;
    return count;
}

export function treeOf(recipe: Recipe, all: boolean, now = Date.now()): Tree {
    const path = recipe.path();
    const line = spotsOf(path, recipe.startName, now);
    const main = line.spots.map((spot): Placed => ({ ...spot, version: recipe.version, y: MAIN_Y, side: false }));
    const others = recipe.versions.filter(({ id }) => id !== recipe.version);
    const lately = others.filter(({ away }) => !away).sort((a, b) => (recipe.step(b.last)?.t ?? b.begun) - (recipe.step(a.last)?.t ?? a.begun));
    const drawn = all ? others : lately.slice(0, SHOWN);

    /** Those placed already: their steps, and where each one that is seen stands. */
    const placed = [{ ids: path.map(({ id }) => id), spots: main, branch: null as Branch | null }];
    const parents = new Map<Branch, Branch | null>();
    for (const version of [...drawn].sort((a, b) => a.id - b.id)) {
        const steps = recipe.path(version.id);
        const ids = steps.map(({ id }) => id);
        const [first] = placed.map((other) => ({ other, shared: common(ids, other.ids) })).sort((a, b) => b.shared - a.shared);
        const { other, shared } = first!;
        const had = new Set(other.ids.slice(0, shared));
        const leaves = other.spots.filter(({ id }) => id === 0 || had.has(id)).at(-1) ?? null;
        // It may leave a branch before that one's own first step: then where that one leaves.
        const from = leaves ? leaves.x + leaves.width / 2 : other.branch!.from.x;
        const branch: Branch = { version, y: 0, from: { x: from, y: 0 }, end: 0, spots: [] };
        parents.set(branch, leaves ? other.branch : parents.get(other.branch!) ?? null);
        let x = from + BEND;
        for (const step of steps.slice(shared)) {
            if (step.quiet) continue;
            const is = about(step);
            const width = is.kind === 'move' && !step.name ? TICK : SIDE_TILE;
            branch.spots.push({ id: step.id, step, about: is, x, width, version: version.id, y: 0, side: true });
            x += width + GAP;
        }
        branch.end = x + GAP;
        placed.push({ ids, spots: branch.spots, branch });
    }

    // The one that leaves last is nearest, so that none crosses another.
    const standing = recipe.at === null ? null : main.filter(({ id }) => id === 0 || recipe.place(id) <= recipe.place(recipe.at!)).at(-1)!;
    const next = standing && { x: standing.x + standing.width / 2, y: 0 };
    const branches = [...parents.keys()].sort((a, b) => b.from.x - a.from.x || b.version.id - a.version.id);
    const rows: (Branch | { x: number; y: number })[] = [...branches];
    if (next) rows.splice(branches.filter(({ from }) => from.x > next.x).length, 0, next);
    rows.forEach((row, n) => { row.y = MAIN + LANE * n + LANE / 2 - 2; });
    for (const branch of branches) for (const spot of branch.spots) spot.y = branch.y;
    for (const branch of branches) branch.from.y = parents.get(branch)?.y ?? MAIN_Y;

    const folded = others.length - branches.length;
    const named = others.length ? wide(versionName(recipe.versions.find(({ id }) => id === recipe.version)!)) + 150 : 0;
    return {
        main, branches, next, folded, lanes: rows.length,
        width: Math.max(line.width + named, ...branches.map(({ end, version }) => end + wide(versionName(version)) + 40), next ? next.x + 380 : 0),
    };
}

/** The line of a branch: out of the step it leaves, round and along. */
export function bend({ from, y, end }: { from: { x: number; y: number }; y: number; end: number }): string {
    const down = y - from.y;
    return `M${from.x} ${from.y}C${from.x} ${from.y + down * 0.72} ${from.x + 8} ${y} ${from.x + BEND - 6} ${y}L${Math.max(end, from.x + BEND)} ${y}`;
}
