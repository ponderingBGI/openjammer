/** Columns side by side that a hand goes across: the steps of a sequencer, the drawbars of an organ. */
export function columns(count: number, width: number) {
    /** The column at a place, also past the sides. */
    const at = (x: number): number => Math.min(count - 1, Math.max(0, Math.floor(x / width)));
    const middle = (column: number): number => (column + 0.5) * width;
    /** The ones a hand passed on its way, without the one it came from, each at the height it was there: a quick hand leaves no gaps. */
    const passed = (from: readonly [x: number, y: number], to: readonly [x: number, y: number]): Array<[column: number, y: number]> => {
        const [first, last] = [at(from[0]), at(to[0])];
        if (first === last) return [[last, to[1]]];
        const on = Math.sign(last - first);
        return Array.from({ length: Math.abs(last - first) }, (_, i): [number, number] => {
            const column = first + on * (i + 1);
            if (column === last) return [column, to[1]];
            return [column, from[1] + (to[1] - from[1]) * ((middle(column) - from[0]) / (to[0] - from[0]))];
        });
    };
    return { at, middle, passed };
}
