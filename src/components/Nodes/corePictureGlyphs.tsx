/**
 * The Picture face's glyphs and a small rule about More, shared by the card
 * (`CorePictureCard.tsx`), its parts (`CorePictureParts.tsx`) and Studio.
 * Stroke-only icons on a 16 px grid, drawn in the text's colour.
 */

/* eslint-disable react/only-export-components -- glyphs and a rule: no component to refresh */

import type { ReactNode } from 'react';
import { moreInputs, type FamilyGlyph, type Generator, type Shape } from '../../core/corePictures';
import type { Kind } from '../../core/protocol';

export const svg = (children: ReactNode, size = 14) => <svg viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>;

export const FAMILY_GLYPHS: Readonly<Record<FamilyGlyph, ReactNode>> = {
    chat: svg(<path d="M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H8l-3 2.5v-2.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1z" />),
    spark: svg(<path d="M8 1.8c.5 3.4 2.4 5.6 6.2 6.2-3.8.6-5.7 2.8-6.2 6.2-.5-3.4-2.4-5.6-6.2-6.2 3.8-.6 5.7-2.8 6.2-6.2z" />),
    graph: svg(<><rect x="1.8" y="2.5" width="4.4" height="3.6" rx="1" /><rect x="9.8" y="9.9" width="4.4" height="3.6" rx="1" /><path d="M6.2 4.3h2.3a1.3 1.3 0 0 1 1.3 1.3v4.3" /></>),
    cloud: svg(<path d="M4.6 12.5h7a2.9 2.9 0 0 0 .3-5.8 4 4 0 0 0-7.6-.9A3.4 3.4 0 0 0 4.6 12.5z" />),
    frame: svg(<><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="M2.5 11.5l3.5-3.5 3 3 2-2 2.5 2.5" /></>),
};

export const SHAPE_GLYPHS: Readonly<Record<Shape, ReactNode>> = {
    square: svg(<rect x="3.5" y="3.5" width="9" height="9" rx="1.2" />),
    wide: svg(<rect x="1.8" y="4.5" width="12.4" height="7" rx="1.2" />),
    tall: svg(<rect x="4.5" y="1.8" width="7" height="12.4" rx="1.2" />),
};

/** Stop: a filled square, the one glyph every player knows. */
export const STOP_GLYPH = <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false"><rect x="3" y="3" width="10" height="10" rx="1.5" fill="currentColor" /></svg>;

/** A wire brings the words: two links of a chain. */
export const LINK_GLYPH = svg(<><path d="M6.6 9.4l2.8-2.8" /><path d="M7.3 4.6l1-1a2.6 2.6 0 013.7 3.7l-1 1" /><path d="M8.7 11.4l-1 1a2.6 2.6 0 01-3.7-3.7l1-1" /></>, 12);
/** Live: a small bolt, the generator answering as fast as the hands move. */
export const LIVE_GLYPH = svg(<path d="M9 1.8L3.8 9h3.8l-.8 5.2L12.2 7H8.4L9 1.8z" />, 12);

export const MORE_GLYPH = svg(<><path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" /><path d="M5.5 3v3M10.5 6.5v3M7 10v3" /></>);

/** The empty frame's glyph: a small picture, a frame with a sun and a hill line, stroke only. */
export const EMPTY_GLYPH = <svg className="core-picture-card__empty-glyph" viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" data-picture-empty-glyph>
    <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
    <circle cx="15.5" cy="9.5" r="1.8" />
    <path d="M3.5 17l5-5.2 4 4 2.4-2.3 5.6 5.3" />
</svg>;


/** Whether a generator has anything under More (inputs neither drawn nor wired; one kept only for older patches, only once a patch sets it). */
export function hasMore(kind: Kind, generator: Generator, driven: Record<string, string>, values: Readonly<Record<string, unknown>>): boolean {
    return moreInputs(kind, generator, values).some((port) => !(port.name in driven));
}

/** Open in Studio: a frame with its corners drawn out, the one glyph for "larger, alone". */
export const STUDIO_GLYPH = svg(<><path d="M2.5 6V3.5a1 1 0 0 1 1-1H6M10 2.5h2.5a1 1 0 0 1 1 1V6M13.5 10v2.5a1 1 0 0 1-1 1H10M6 13.5H3.5a1 1 0 0 1-1-1V10" /></>);

/** What a workflow makes, before it made any: a film frame, a sound, lines of text. */
export const VIDEO_GLYPH = svg(<><rect x="1.8" y="3" width="12.4" height="10" rx="1.5" /><path d="M6.7 6v4l3.4-2z" /></>, 28);
export const SOUND_GLYPH = svg(<path d="M2 8h.01M4.4 6v4M6.8 3.5v9M9.2 5.5v5M11.6 4.5v7M14 8h.01" />, 28);
export const TEXT_GLYPH = svg(<path d="M3 4.5h10M3 8h10M3 11.5h6" />, 28);

/** A file that a card cannot show: a sheet with a folded corner. */
export const FILE_GLYPH = svg(<><path d="M9.5 1.8H4.3a1 1 0 0 0-1 1v10.4a1 1 0 0 0 1 1h7.4a1 1 0 0 0 1-1V5z" /><path d="M9.5 1.8V5h3.2" /></>, 28);

/** A plus: another of something. */
export const PLUS_GLYPH = svg(<path d="M8 3.5v9M3.5 8h9" />);

/** Copy: the command that allows a generator, outside the desktop app. */
export const COPY_GLYPH = svg(<><rect x="5.2" y="5.2" width="8.6" height="8.6" rx="1.6" /><path d="M10.8 3.2v-.4a1.6 1.6 0 00-1.6-1.6h-6a1.6 1.6 0 00-1.6 1.6v6a1.6 1.6 0 001.6 1.6h.4" /></>, 14);
