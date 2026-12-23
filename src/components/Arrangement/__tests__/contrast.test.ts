import { describe, expect, it } from 'vitest';
import Color from 'colorjs.io';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import light from '../../../../packages/oj-tokens/tokens/themes/light.json';
import dark from '../../../../packages/oj-tokens/tokens/themes/dark.json';
import { noteForce } from '../../PianoRoll/geometry';
import { TRACK_TINTS } from '../trackTint';

type RGB = [number, number, number];
type ColorKey = keyof typeof light.color;
type ThemeFile = { color: Record<ColorKey, { $value: string }> };
const rgb = (value: string | Color): RGB => {
    const color = (typeof value === 'string' ? new Color(value) : value).to('srgb');
    return color.coords.map((channel) => Math.max(0, Math.min(1, channel ?? 0)) * 255) as RGB;
};
const blend = (foreground: RGB, background: RGB, alpha: number): RGB => foreground.map((channel, index) => channel * alpha + background[index]! * (1 - alpha)) as RGB;
const parse = (source: string, background: RGB): RGB => {
    const mix = source.match(/^color-mix\(in oklab,\s*(#[\da-f]{3,8}|rgba?\([^)]+\)|oklch\([^)]+\))\s+([\d.]+)%,\s*transparent\)$/i);
    return mix ? blend(rgb(mix[1]!), background, Number(mix[2]) / 100) : rgb(source);
};
const luminance = ([r, g, b]: RGB) => [r, g, b].map((channel) => channel / 255).map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index]!, 0);
const ratio = (a: RGB, b: RGB) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
const mixOklab = (first: string, second: string, firstWeight: number): RGB =>
    rgb(Color.mix(new Color(second), new Color(first), firstWeight, { space: 'oklab' }));
const value = (theme: ThemeFile, key: ColorKey) => theme.color[key].$value;
const contrast = (theme: ThemeFile, foreground: ColorKey, background: ColorKey) => {
    const ground = rgb(value(theme, background));
    return ratio(parse(value(theme, foreground), ground), ground);
};
/**
 * A note is its track's colour mixed into the lane by how hard it was played
 * (`noteForce`), with a rim of that colour deepened by the ink of the text. Both
 * weights are read from the code that ships: a gate that restates a constant
 * can only ever agree with itself.
 */
const ROLL_CSS = readFileSync(resolve(process.cwd(), 'src/components/PianoRoll/PianoRoll.css'), 'utf8');
const RIM_TINT_WEIGHT = Number(/--piano-roll-note-ink:\s*color-mix\(in oklab,\s*var\(--track-tint\)\s*([\d.]+)%,\s*var\(--text-primary\)\)/.exec(ROLL_CSS)?.[1] ?? 'NaN') / 100;
/** `.piano-roll__row.is-black` is the lane-alt tint at this alpha over the lane. */
const BLACK_ROW_ALPHA = Number(/\.piano-roll__row\.is-black\s*{\s*background:\s*color-mix\(in oklab,\s*var\(--timeline-lane-alt-bg\)\s*([\d.]+)%/.exec(ROLL_CSS)?.[1] ?? 'NaN') / 100;
/** CIE L* — the perceptual lightness the velocity ramp is measured in. */
const lstar = (color: RGB) => new Color('srgb', color.map((channel) => channel / 255) as RGB).to('lab').coords[0]!;

/**
 * The ground a note can stand on besides the lane: a clip's body, which is the
 * clip's colour mixed with the track's. Inside a clip that wash fades to a
 * third, so the whole of it is the hardest case.
 */
const SURFACE_CSS = readFileSync(resolve(process.cwd(), 'src/components/Arrangement/ArrangementSurface.css'), 'utf8');
/** The record ghost's danger wash weight and its marks' opacity, read from the sheet. */
const GHOST_WASH_WEIGHT = Number(/\.arrangement-record-ghost \{[^}]*background:\s*color-mix\(in oklab,\s*var\(--accent-danger\)\s*([\d.]+)%/.exec(SURFACE_CSS)?.[1] ?? 'NaN') / 100;
const GHOST_MARK_RULE = /\.arrangement-record-ghost > span \{([^}]*)\}/.exec(SURFACE_CSS)?.[1] ?? '';
const GHOST_MARK_ALPHA = Number(/opacity:\s*([\d.]+)/.exec(GHOST_MARK_RULE)?.[1] ?? 'NaN');
const GHOST_MARK_TOKEN = /background:\s*var\((--[\w-]+)\)/.exec(GHOST_MARK_RULE)?.[1] ?? '';
const CLIP_TINT_WEIGHT = Number(/\.arrangement-clip\s*{[^}]*background:\s*color-mix\(in oklab,\s*var\(--track-tint\)\s*([\d.]+)%,\s*var\(--timeline-clip-bg\)\)/s.exec(SURFACE_CSS)?.[1] ?? 'NaN') / 100;
/** `var(--accent-secondary)` → `accentSecondary`, so the palette is never re-typed. */
const TRACK_TINT_KEYS = TRACK_TINTS.map((tint) => tint.replace(/^var\(--|\)$/g, '').replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase()) as ColorKey);

const washContrast = (
    theme: ThemeFile,
    ink: ColorKey,
    state: ColorKey,
    stateWeight: number,
) =>
    ratio(
        rgb(value(theme, ink)),
        mixOklab(value(theme, state), value(theme, 'bgTertiary'), stateWeight),
    );

describe.each([['light', light], ['dark', dark]] as const)('%s arrangement contrast floors', (_name, theme) => {
    it.each([
        ['textPrimary', 'timelineLaneBg', 4.5],
        ['textSecondary', 'timelineChromeBg', 4.5],
        ['textMuted', 'timelineClipMutedBg', 4.5],
        ['timelineClipBorder', 'timelineLaneBg', 3],
        ['timelineClipBorder', 'timelineClipBg', 3],
        ['timelineNoteFill', 'timelineLaneBg', 3],
        ['timelineNoteFill', 'timelineClipBg', 3],
        ['timelinePlayhead', 'timelineLaneBg', 3],
        ['timelinePlayhead', 'timelineClipBg', 3],
        ['timelineSelection', 'timelineClipBg', 3],
        ['textPrimary', 'timelineClipBg', 3],
    ] as const)('%s clears its floor against %s', (foreground, background, floor) => {
        expect(contrast(theme, foreground, background)).toBeGreaterThanOrEqual(floor);
    });

    it('keeps the bar rhythm at 1.5:1 against the lane', () => {
        expect(contrast(theme, 'timelineGridBar', 'timelineLaneBg')).toBeGreaterThanOrEqual(1.5);
    });

    /*
     * The two graphical objects W4-TB's redesign leans on. Both are non-text UI
     * components under WCAG 1.4.11, so 3:1 against their ground is the floor —
     * and the level bead in particular is the ONE thing on this surface that
     * reports live sound, so it can never be the dimmest pixel on the header.
     */
    it.each([
        ['successInk', 'timelineChromeBg'],
        ['successInk', 'bgTertiary'],
    ] as const)('keeps the %s level bead readable on %s', (foreground, background) => {
        expect(contrast(theme, foreground, background)).toBeGreaterThanOrEqual(3);
    });

    const grounds: [string, (tint: ColorKey) => RGB][] = [
        ['a white-key row', () => rgb(value(theme, 'timelineLaneBg'))],
        ['a black-key row', () => blend(rgb(value(theme, 'timelineLaneAltBg')), rgb(value(theme, 'timelineLaneBg')), BLACK_ROW_ALPHA)],
        ['the clip\'s own wash', (tint) => mixOklab(value(theme, tint), value(theme, 'timelineClipBg'), CLIP_TINT_WEIGHT)],
    ];
    const noteFill = (tint: ColorKey, velocity: number) => mixOklab(value(theme, tint), value(theme, 'timelineLaneBg'), noteForce(velocity));

    /* The rim draws the note, whatever its velocity: it alone has to stand 3:1 off the ground. */
    it.each(grounds)('keeps the rim of a note above 3:1 on %s, in every colour a track can have', (_where, groundOf) => {
        for (const tint of TRACK_TINT_KEYS) {
            const rim = mixOklab(value(theme, tint), value(theme, 'textPrimary'), RIM_TINT_WEIGHT);
            expect(ratio(rim, groundOf(tint)), tint).toBeGreaterThanOrEqual(3);
        }
    });

    /* Dynamics are read from the fill, so soft and loud have to look different. */
    it('fills a note more the harder it was played, enough to be seen', () => {
        const ground = lstar(rgb(value(theme, 'timelineLaneBg')));
        for (const tint of TRACK_TINT_KEYS) {
            const away = [0, 32, 64, 96, 127].map((velocity) => Math.abs(lstar(noteFill(tint, velocity)) - ground));
            for (let index = 1; index < away.length; index++) expect(away[index]!, tint).toBeGreaterThan(away[index - 1]!);
            expect(away.at(-1)! - away[0]!, tint).toBeGreaterThanOrEqual(20);
        }
    });

    it.each(['accentPrimary', 'accentSecondary'] as const)(
        'keeps text-on-accent readable on %s',
        (background) => {
            expect(contrast(theme, 'textOnAccent', background)).toBeGreaterThanOrEqual(4.5);
        },
    );

    it.each([
        ['accentInk', 'accentPrimary'],
        ['successInk', 'accentSuccess'],
        ['warningInk', 'accentWarning'],
        ['dangerInk', 'accentDanger'],
        ['audioInk', 'audioConnection'],
    ] as const)('%s clears its own %s wash', (ink, state) => {
        for (const percentage of [10, 18]) {
            expect(washContrast(theme, ink, state, percentage / 100)).toBeGreaterThanOrEqual(4.5);
        }
    });

    it.each(['bgTertiary', 'bgCanvas', 'bgNode', 'bgNodeHeader'] as const)(
        'keeps danger ink readable on %s',
        (background) => {
            expect(contrast(theme, 'dangerInk', background)).toBeGreaterThanOrEqual(4.5);
        },
    );

    it.each(['bgTertiary', 'bgCanvas', 'bgNode'] as const)(
        'keeps control boundaries visible on %s',
        (background) => {
            expect(contrast(theme, 'borderControl', background)).toBeGreaterThanOrEqual(3);
        },
    );
});

describe('what these gates read is there', () => {
    it('finds the weights of the rim and of the black rows in PianoRoll.css', () => {
        expect(ROLL_CSS.match(/--piano-roll-note-ink:/g), 'the ink is declared once').toHaveLength(1);
        for (const weight of [RIM_TINT_WEIGHT, BLACK_ROW_ALPHA]) {
            expect(weight).toBeGreaterThan(0);
            expect(weight).toBeLessThanOrEqual(1);
        }
    });

    /*
     * The clip ground is the one the gate above got wrong. If this parse ever
     * silently returns NaN the tinted rows become `NaN`-weighted mixes and stop
     * measuring anything, so the parse is asserted as well as used — and the
     * palette must be non-empty, or the `it.each` spread contributes no rows at
     * all and the whole clip-body case vanishes without a single failure.
     */
    it('parses the clip tint weight out of ArrangementSurface.css and knows the palette', () => {
        expect(CLIP_TINT_WEIGHT).toBeGreaterThan(0);
        expect(CLIP_TINT_WEIGHT).toBeLessThanOrEqual(1);
        expect(TRACK_TINT_KEYS.length).toBe(TRACK_TINTS.length);
        expect(TRACK_TINT_KEYS.length).toBeGreaterThan(0);
        for (const key of TRACK_TINT_KEYS) expect(Object.keys(light.color)).toContain(key);
    });

    /*
     * And the reason this row is not the one it replaced: the clip ground is
     * genuinely a different colour from the lane. `--timeline-clip-bg` equals
     * `--timeline-lane-bg` in both themes, so without the tint mixed in, "a clip
     * body" was a second copy of the white-key row.
     */
    it('measures a clip ground that is not simply the lane again', () => {
        for (const theme of [light, dark] as ThemeFile[]) {
            const lane = rgb(value(theme, 'timelineClipBg'));
            for (const tint of TRACK_TINT_KEYS) {
                const tinted = mixOklab(value(theme, tint), value(theme, 'timelineClipBg'), CLIP_TINT_WEIGHT);
                expect(tinted.some((channel, index) => Math.abs(channel - lane[index]!) > 1)).toBe(true);
            }
        }
    });
});

describe('theme token schema', () => {
    it('declares the same digit-free key set in both themes', () => {
        const keys = Object.keys(light.color).sort();
        expect(Object.keys(dark.color).sort()).toEqual(keys);
        expect(keys.filter((key) => /\d/.test(key))).toEqual([]);
    });
});

/**
 * A mark on the timeline is neither a port nor a cable, so it never wears their
 * colours, and it is read, so it takes an ink: `--accent-two-ink`, "the readable
 * ink of the SECOND accent". The wiring violet is tuned for the core of a socket
 * and stood 2.57:1 off its ground here.
 */
describe('marks that must be read clear the 3:1 floor', () => {
    const MARK_FLOOR = 3;

    /** The record ghost's captured notes, over the ghost's OWN ground: the danger
     *  wash at its real weight over the lane, not the bare lane. */
    const recordGhostMark = (theme: ThemeFile) => {
        const ground = mixOklab(value(theme, 'accentDanger'), value(theme, 'timelineLaneBg'), GHOST_WASH_WEIGHT);
        return ratio(blend(rgb(value(theme, 'accentTwoInk')), ground, GHOST_MARK_ALPHA), ground);
    };

    it('the record ghost captured-note marks, in both themes', () => {
        expect(GHOST_WASH_WEIGHT, 'the wash weight is read from the sheet').toBeGreaterThan(0);
        expect(GHOST_MARK_TOKEN, 'the marks wear the second accent INK, not the accent').toBe('--accent-two-ink');
        expect(recordGhostMark(light as ThemeFile)).toBeGreaterThanOrEqual(MARK_FLOOR);
        expect(recordGhostMark(dark as ThemeFile)).toBeGreaterThanOrEqual(MARK_FLOOR);
        expect(recordGhostMark(light as ThemeFile)).toBeGreaterThan(5);
    });

    it('spends no wiring token on a timeline mark', () => {
        // The law, held on the sheets rather than on a memory of having fixed it.
        // Comments are stripped so this file's own prose can name the token.
        const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
        for (const [name, css] of [['PianoRoll.css', ROLL_CSS], ['ArrangementSurface.css', SURFACE_CSS]] as const) {
            expect(strip(css), `${name} paints with the port/cable violet`).not.toMatch(/--universal-connection/);
            expect(strip(css), `${name} paints with the port/cable grey`).not.toMatch(/--control-connection/);
        }
    });
});
