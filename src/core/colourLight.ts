/**
 * A core `colour` as a screen shows it, and back. The core counts in linear
 * light; a screen, a colour well and CSS in sRGB. Without the step between, a
 * colour picked is not the colour that comes out.
 */

type Colour = readonly [r: number, g: number, b: number, a: number];

const clamp = (n: number) => Math.min(1, Math.max(0, n));
const toScreen = (light: number) => Math.round((light <= 0.0031308 ? light * 12.92 : 1.055 * light ** (1 / 2.4) - 0.055) * 255);
const toLight = (byte: number) => (byte / 255 <= 0.04045 ? byte / 255 / 12.92 : ((byte / 255 + 0.055) / 1.055) ** 2.4);

/** `#rrggbb`, without the alpha. */
export const hexOfColour = ([r, g, b]: Colour) => `#${[r, g, b].map((n) => toScreen(clamp(n)).toString(16).padStart(2, '0')).join('')}`;

/** The colour a well was set to, at the alpha `a`. */
export function colourOfHex(hex: string, a: number): [number, number, number, number] {
    const channel = (at: number) => toLight(parseInt(hex.slice(at, at + 2), 16));
    return [channel(1), channel(3), channel(5), a];
}

/** What a watched colour (`r,g,b,a`) looks like, for CSS, or undefined when it is none. */
export function cssOfColour(value: string | undefined): string | undefined {
    const parts = value?.split(',').map(Number);
    if (!parts || parts.length < 3 || parts.some((n) => !Number.isFinite(n))) return undefined;
    const [r, g, b, a = 1] = parts.map(clamp);
    return `rgb(${toScreen(r!)} ${toScreen(g!)} ${toScreen(b!)} / ${a})`;
}
