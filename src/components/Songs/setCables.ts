/**
 * The set as it lies on the table: a cable from each song to the one that
 * comes after it. It goes along with a sheet in the hand, and with those that
 * go to another place.
 */

import { GAP } from './deskLayout';

interface End {
    x: number;
    y: number;
}

/** How far from the edge of a sheet its plug is. */
const PLUG = 7;

/** From the right of a sheet to the left of the next one; at the end of a row under the names, to the row below. */
export function wayTo(from: End, to: End, below: number | null): string {
    if (below !== null) {
        const [out, round] = [GAP / 2, 12];
        const [right, left] = [from.x + out, to.x - out];
        return `M ${from.x} ${from.y} H ${right - round} q ${round} 0 ${round} ${round} V ${below - round} q 0 ${round} ${-round} ${round} H ${left + round} q ${-round} 0 ${-round} ${round} V ${to.y - round} q 0 ${round} ${round} ${round} H ${to.x}`;
    }
    const far = Math.hypot(to.x - from.x, to.y - from.y);
    const pull = Math.max(GAP / 2, Math.min(180, far * 0.42));
    // A short one is taut, a long one hangs.
    const hangs = Math.min(40, Math.max(0, far - GAP) * 0.12);
    return `M ${from.x} ${from.y} C ${from.x + pull} ${from.y + hangs} ${to.x - pull} ${to.y + hangs} ${to.x} ${to.y}`;
}

/** Draw the cables of `list` from where its sheets are seen now. A sheet in the hand leans a little: its middle is what counts. */
export function drawSetCables(list: HTMLElement): void {
    const lines = list.querySelectorAll<SVGPathElement>('.set-cable');
    if (!lines.length) return;
    const table = list.getBoundingClientRect();
    // Seen from further off or nearer, on the way into a sheet.
    const scale = table.width / list.offsetWidth || 1;
    const lies = (id: string) => {
        const sheet = list.querySelector<HTMLElement>(`.song-sheet[data-song="${CSS.escape(id)}"]`);
        if (!sheet) return null;
        const row = sheet.closest('li')!;
        // One that has a place already is waited for there.
        const inHand = sheet.popover !== null && !sheet.hasAttribute('data-comes');
        const { left, top, width } = (inHand || sheet.popover === null ? sheet : row).getBoundingClientRect();
        const height = inHand ? sheet.getBoundingClientRect().height : sheet.offsetHeight * scale;
        const half = sheet.offsetWidth / 2 + PLUG;
        const [x, y] = [(left + width / 2 - table.left) / scale + list.scrollLeft, (top + height / 2 - table.top) / scale + list.scrollTop];
        return { left: { x: x - half, y }, right: { x: x + half, y }, inHand, row };
    };
    for (const line of lines) {
        const [from, to] = [lies(line.dataset.from!), lies(line.dataset.to!)];
        if (!from || !to) continue;
        const wraps = !from.inHand && !to.inHand && to.left.y > from.right.y + from.row.offsetHeight / 2;
        const below = wraps ? from.row.offsetTop + from.row.offsetHeight + (to.row.offsetTop - from.row.offsetTop - from.row.offsetHeight) / 2 : null;
        const way = wayTo(from.right, to.left, below);
        for (const path of line.parentElement!.querySelectorAll('path')) path.setAttribute('d', way);
        const [out, into] = line.parentElement!.querySelectorAll('circle');
        for (const [plug, at] of [[out, from.right], [into, to.left]] as const) {
            plug?.setAttribute('cx', String(at.x));
            plug?.setAttribute('cy', String(at.y));
        }
    }
}
