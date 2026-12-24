/**
 * Every card of a canvas laid out anew, as large as the window can show them
 * all. The sound goes from left to right: what a card hears stands before it,
 * one row under the other, and where that would be a tall strip seen from far
 * away the rows go on in another column, as the words of a newspaper do.
 */

import { BELOW, JOINED, type CardBox, type CardSize } from './spawnPlacement';

/** One card and all that ends in it, on a sheet of its own. */
interface Block extends CardSize {
    at: Array<{ id: string; x: number; y: number }>;
    /** How far down the card stands that all of it ends in. */
    out: number;
}
/** What stands beside each other, and how far down the last column's blocks end. */
interface Sheet extends CardSize {
    at: Block['at'];
    outs: number[];
}

/** So much taller than the last is each height that is tried. */
const TRIED = 1.08;
/** Another column is only begun where all of it is seen this much larger. */
const WORTH = 1.03;

/**
 * Which card each one goes on in. One that goes to several stands before the
 * one that is furthest from the end, so that a sound and its echo are in one
 * row. Of a loop one cable goes back.
 */
function whereTo(ids: readonly string[], joins: ReadonlyArray<{ from: string; to: string }>): Map<string, string> {
    const goes = new Map<string, Set<string>>(ids.map((id) => [id, new Set()]));
    for (const { from, to } of joins) if (from !== to && goes.has(to)) goes.get(from)?.add(to);
    const steps = new Map<string, number>();
    const stepsFrom = (id: string): number => {
        const known = steps.get(id);
        if (known !== undefined) return known;
        steps.set(id, 0);
        const most = Math.max(0, ...[...goes.get(id)!].map((next) => 1 + stepsFrom(next)));
        steps.set(id, most);
        return most;
    };
    ids.forEach(stepsFrom);
    const into = new Map<string, string>();
    const endsIn = (id: string, end: string): boolean => {
        for (let at: string | undefined = id; at !== undefined; at = into.get(at)) if (at === end) return true;
        return false;
    };
    for (const id of ids) {
        const next = [...goes.get(id)!].sort((a, b) => steps.get(b)! - steps.get(a)!).find((one) => !endsIn(one, id));
        if (next !== undefined) into.set(id, next);
    }
    return into;
}

/** Blocks under each other, no column taller than `tall` where a block is not that itself. What ends there ends at the right. */
function inColumns(blocks: readonly Block[], tall: number, apart: number): Sheet {
    const columns: Block[][] = [];
    let height = 0;
    for (const block of blocks) {
        if (!columns.length || height + apart + block.height > tall) {
            columns.push([]);
            height = -apart;
        }
        columns.at(-1)!.push(block);
        height += apart + block.height;
    }
    const sheet: Sheet = { width: -JOINED, height: 0, at: [], outs: [] };
    for (const column of columns) {
        const right = sheet.width + JOINED + Math.max(...column.map(({ width }) => width));
        let y = 0;
        sheet.outs = [];
        for (const block of column) {
            for (const card of block.at) sheet.at.push({ id: card.id, x: right - block.width + card.x, y: y + card.y });
            sheet.outs.push(y + block.out);
            sheet.height = Math.max(sheet.height, y + block.height);
            y += block.height + apart;
        }
        sheet.width = right;
    }
    return sheet;
}

/** A place for each of `ids`, those named first at the top. `view` is what the window shows of the canvas at life size. */
export function inBlocks(ids: readonly string[], joins: ReadonlyArray<{ from: string; to: string }>, sizeOf: (id: string) => CardSize, view: CardSize): Map<string, CardBox> {
    if (!ids.length) return new Map();
    const into = whereTo(ids, joins);
    const heard = new Map<string, string[]>();
    for (const id of ids) {
        const to = into.get(id);
        if (to !== undefined) heard.set(to, [...(heard.get(to) ?? []), id]);
    }
    const sizes = new Map(ids.map((id) => [id, sizeOf(id)]));
    const blockOf = (id: string, tall: number): Block => {
        const { width, height } = sizes.get(id)!;
        const before = heard.get(id);
        if (!before) return { width, height, at: [{ id, x: 0, y: 0 }], out: 0 };
        const sheet = inColumns(before.map((one) => blockOf(one, tall)), tall, BELOW);
        // Level with one it hears, the one in the middle, so that their cable is straight.
        const y = sheet.outs[Math.floor((sheet.outs.length - 1) / 2)]!;
        return { width: sheet.width + JOINED + width, height: Math.max(sheet.height, y + height), at: [...sheet.at, { id, x: sheet.width + JOINED, y }], out: y };
    };
    // What is wired to nothing comes last.
    const wired = new Set(joins.flatMap(({ from, to }) => [from, to]));
    const ends = ids.filter((id) => !into.has(id)).sort((a, b) => Number(wired.has(b)) - Number(wired.has(a)));
    const sheetOf = (tall: number) => inColumns(ends.map((id) => blockOf(id, tall)), tall, 2 * BELOW);
    /** From how much further away than life size all of it is seen. */
    const away = ({ width, height }: CardSize) => Math.max(1, width / view.width, height / view.height);
    let best = sheetOf(Infinity);
    for (let tall = best.height / TRIED; tall > Math.max(...[...sizes.values()].map(({ height }) => height)); tall /= TRIED) {
        const next = sheetOf(tall);
        if (away(next) * WORTH < away(best)) best = next;
    }
    return new Map(best.at.map(({ id, x, y }) => [id, { x, y, ...sizes.get(id)! }]));
}
