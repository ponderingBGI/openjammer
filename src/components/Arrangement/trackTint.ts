import type { ArrangementTrack } from '../../song/types';

/**
 * The paper palette a track falls back to when it has no colour of its own.
 *
 * These are semantic tokens, not literals, so a theme swap re-tints the whole
 * arrangement without touching a line of component code — the same rule the
 * rest of the surface lives by.
 *
 * Danger and muted-grey are deliberately NOT in it. On this surface red already
 * means "recording / faulted" and grey already means "muted", so a track that
 * happened to hash to either would be wearing a state it is not in.
 */
export const TRACK_TINTS = [
    'var(--accent-secondary)',
    'var(--accent-success)',
    'var(--audio-connection)',
    'var(--universal-connection)',
    'var(--accent-warning)',
    'var(--track-blue)',
    'var(--track-pink)',
    'var(--track-olive)',
] as const;

/** So many of them, from the first on, are a track's own by its instrument. The others are for songs of more tracks: they are given, and kept in the song. */
const OWN = 5;

/**
 * A track's tint: its own colour if it has one, otherwise a stable pick from
 * the palette. Derived from its instrument, so a lane keeps its colour when it
 * becomes a track, and the same track keeps the same colour across reloads — a performer learns "the green lane is the bass" in one set,
 * and a colour that shuffled on load would unteach it every time.
 *
 * Shared by the lane, the clip and the drag ghost so all three agree.
 */
export function trackTint(track: ArrangementTrack): string {
    return track.color || TRACK_TINTS[ownTint(track)]!;
}

const ownTint = (track: ArrangementTrack) => [...track.ref].reduce((sum, character) => sum + character.charCodeAt(0), 0) % OWN;

/** The palette as it is painted now, and how many of `tracks` wear each of its colours. None where nothing is painted. */
function wardrobe(tracks: readonly ArrangementTrack[]): { hex: string; worn: number }[] {
    if (typeof document === 'undefined') return [];
    const root = getComputedStyle(document.documentElement);
    const palette = TRACK_TINTS.map((tint) => paintedHex(root.getPropertyValue(tint.slice(4, -1)).trim()));
    if (palette.includes(UNSET_SWATCH_HEX)) return [];
    return palette.map((hex, index) => ({ hex, worn: tracks.filter((track) => (track.color ? track.color.toLowerCase() === hex : ownTint(track) === index)).length }));
}

/**
 * Colours for `count` tracks that come into the song together: those the song
 * wears least, so that they are told apart. None where nothing is painted.
 */
export function newTints(tracks: readonly ArrangementTrack[], count: number): string[] {
    const colours = wardrobe(tracks);
    if (!colours.length) return [];
    return Array.from({ length: count }, () => {
        const least = colours.reduce((a, b) => (b.worn < a.worn ? b : a));
        least.worn += 1;
        return least.hex;
    });
}

/** `track` as it joins `tracks`: in its own colour, or where one of them wears that already, in the one worn least. */
export function toldApart(track: ArrangementTrack, tracks: readonly ArrangementTrack[]): ArrangementTrack {
    if (track.color || !wardrobe(tracks)[ownTint(track)]?.worn) return track;
    return { ...track, color: newTints(tracks, 1)[0] };
}

/**
 * `<input type="color">`'s spec default, and the only literal colour this module
 * is allowed to name. It is reached ONLY when there is no DOM to resolve a token
 * against (a test renderer, a canvas-less environment) — never as a brand colour.
 * The blue this branch's `5b412f5` retired used to sit here instead, so clicking a
 * lane that had no colour of its own opened the OS picker on a hue the app had
 * publicly retired, while the lane itself wore orange.
 */
export const UNSET_SWATCH_HEX = '#000000';

/** `#rrggbb` written by hand, the one shape `<input type="color">` accepts. */
const EXPLICIT_HEX = /^#[0-9a-f]{6}$/i;

/**
 * The track's effective tint as a `#rrggbb` literal, for the ONE control that
 * cannot take a token: the native colour picker.
 *
 * Everything else on this surface paints from `--track-tint` and is correct by
 * construction. The native input is different — the OS dialog opens on whatever
 * hex we hand it, so a hard-coded fallback there is a lie about what the lane is
 * currently wearing. So we resolve the real thing: read the COMPUTED
 * `--track-tint` off the lane (already token-substituted by the engine, whatever
 * theme is live), paint one pixel with it, and read the sRGB bytes back. That is
 * the only route — `oklch()` survives both `getComputedStyle().color` and
 * `canvas.fillStyle` serialization untouched in Chromium, so nothing shorter
 * actually produces a hex.
 *
 * An unresolvable value leaves the pixel at {@link UNSET_SWATCH_HEX}, because an
 * invalid `fillStyle` assignment is ignored and the black we primed with stands.
 */
export function trackTintHex(track: ArrangementTrack, lane: Element | null): string {
    if (track.color && EXPLICIT_HEX.test(track.color)) return track.color;
    if (!lane || typeof document === 'undefined') return UNSET_SWATCH_HEX;
    return paintedHex(getComputedStyle(lane).getPropertyValue('--track-tint').trim());
}

/** What {@link paintedHex} painted before: the palette is asked for with each lane that waits. */
const painted = new Map<string, string>();

/** The hex of a tint, of the palette or a track's own. */
export const tintHex = (tint: string): string => paintedHex(tint.startsWith('var(') ? getComputedStyle(document.documentElement).getPropertyValue(tint.slice(4, -1)).trim() : tint);

/** A colour as CSS writes it, as the hex it is painted in. */
function paintedHex(raw: string): string {
    if (EXPLICIT_HEX.test(raw)) return raw.toLowerCase();
    const known = painted.get(raw);
    if (known) return known;
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return UNSET_SWATCH_HEX;
    context.fillStyle = UNSET_SWATCH_HEX;
    context.fillStyle = raw;
    context.fillRect(0, 0, 1, 1);
    const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
    const hex = `#${[red, green, blue].map((channel) => (channel ?? 0).toString(16).padStart(2, '0')).join('')}`;
    if (hex !== UNSET_SWATCH_HEX) painted.set(raw, hex);
    return hex;
}
