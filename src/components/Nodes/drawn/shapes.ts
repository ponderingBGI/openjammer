/** A picture made of shapes that move: what each looks like is its `make`, in `KindToy.css`. */

export interface Shape {
    make: string;
    d: string;
    /** How lit it is, 0 to 1. */
    lit?: number;
}

const n = (value: number) => Number(value.toFixed(2));

export const box = (x: number, y: number, width: number, height: number, r: number) =>
    `M${n(x + r)} ${n(y)}h${n(width - 2 * r)}a${r} ${r} 0 0 1 ${r} ${r}v${n(height - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${r}h${n(2 * r - width)}a${r} ${r} 0 0 1 ${-r} ${-r}v${n(2 * r - height)}a${r} ${r} 0 0 1 ${r} ${-r}Z`;
export const disc = (x: number, y: number, r: number) => `M${n(x - r)} ${n(y)}a${n(r)} ${n(r)} 0 1 0 ${n(2 * r)} 0a${n(r)} ${n(r)} 0 1 0 ${n(-2 * r)} 0Z`;

/** A string between two points that is `out` of its line in the middle, held at its ends. */
export const bent = (x1: number, y1: number, x2: number, y2: number, out: number) => {
    const long = Math.hypot(x2 - x1, y2 - y1) || 1;
    return `M${n(x1)} ${n(y1)}Q${n((x1 + x2) / 2 - ((y2 - y1) / long) * 2 * out)} ${n((y1 + y2) / 2 + ((x2 - x1) / long) * 2 * out)} ${n(x2)} ${n(y2)}`;
};
/** The room a string takes that swings so far to both sides. */
export const swept = (x1: number, y1: number, x2: number, y2: number, wide: number) =>
    (wide < 0.05 ? '' : `${bent(x1, y1, x2, y2, wide)}${bent(x2, y2, x1, y1, wide).replace('M', 'L')}Z`);

const drawn = new WeakMap<Element, { d: string; lit: string }>();

/** Put the shapes on the paths of a picture, those that changed, with no React in between. */
export function drawShapes(svg: SVGElement | null, shapes: readonly Shape[]): void {
    if (!svg) return;
    const paths = svg.querySelectorAll<SVGPathElement>(':scope > path');
    shapes.forEach(({ d, lit = 0 }, i) => {
        const path = paths[i];
        if (!path) return;
        const [was, light] = [drawn.get(path), lit.toFixed(3)];
        if (was?.d !== d) path.setAttribute('d', d);
        if (was?.lit !== light) path.style.setProperty('--lit', light);
        drawn.set(path, { d, lit: light });
    });
}
