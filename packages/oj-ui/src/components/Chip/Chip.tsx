import type { HTMLAttributes, ReactNode } from 'react';
import { Hint } from '../Hint/Hint';
import type { HintEntry } from '../Hint/hintStore';
import './Chip.css';

export type ChipTone = 'neutral' | 'success' | 'warning' | 'danger';

export interface ChipProps extends HTMLAttributes<HTMLSpanElement> {
    /**
     * Semantic tone. `neutral` (default) is the quiet inset pill; `success`,
     * `warning` and `danger` tint text only via contrast-safe ink tokens.
     */
    tone?: ChipTone;
    /**
     * Leading non-dot glyph/icon. A dot character (`●`, `•`, `·` …) is
     * accepted but intentionally renders nothing: the instrument shows no
     * status dots, and a chip's tone already recolours its label.
     */
    glyph?: ReactNode;
    /** Trailing exact count, set in mono (Mono-Means-Exact) — e.g. a tag tally. */
    count?: number;
    /** Toggled state for a filter chip — lifts onto the node surface. */
    pressed?: boolean;
    /** The chip's label. */
    children?: ReactNode;
    /** What it says on hover, through the one hint system. A plain `title` is taken as the short hint. */
    hint?: string | HintEntry;
}

/**
 * A small Outfit pill/badge with an inset neutral construction. Used for
 * status markers, tags, and toggleable filter chips. Theme-agnostic: styled
 * entirely via semantic CSS variables, so it follows the active theme.
 */
export function Chip({
    tone = 'neutral',
    glyph,
    count,
    pressed = false,
    className,
    children,
    hint,
    title,
    ...rest
}: ChipProps) {
    const isDotString = typeof glyph === 'string' && /^[●•·∙◉○]$/.test(glyph.trim());
    const visibleGlyph = isDotString ? null : glyph;
    const classes = [
        'oj-chip',
        tone !== 'neutral' && `oj-chip--${tone}`,
        pressed && 'is-pressed',
        className,
    ]
        .filter(Boolean)
        .join(' ');

    const entry: HintEntry | undefined =
        typeof hint === 'string' ? { hint } : hint ?? (title ? { hint: title } : undefined);

    const element = (
        <span className={classes} {...rest}>
            {visibleGlyph != null && (
                <span className="oj-chip__glyph" aria-hidden="true">
                    {visibleGlyph}
                </span>
            )}
            {children != null && <span className="oj-chip__label">{children}</span>}
            {count != null && <span className="oj-chip__count">{count}</span>}
        </span>
    );
    return entry ? <Hint {...entry}>{element}</Hint> : element;
}
