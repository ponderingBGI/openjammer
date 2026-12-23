import type { HTMLAttributes, ReactNode } from 'react';
import { Hint } from '../Hint/Hint';
import type { HintEntry } from '../Hint/hintStore';
import './StatusPill.css';

export type StatusPillStatus = 'ok' | 'warn' | 'bad' | 'idle' | 'info';

export interface StatusPillProps extends HTMLAttributes<HTMLSpanElement> {
    /**
     * The condition the pill reports: `ok` (success), `warn` (warning), `bad`
     * (danger), `idle` (muted/inactive), or `info` (the audio ink). Each maps to
     * a semantic token pair — a faint wash of the state colour behind its
     * contrast-safe `*-ink` text — never a literal colour.
     */
    status: StatusPillStatus;
    /**
     * The words that carry the state. A status is never colour alone, so the
     * pill always wraps a label; the tint only says how to read it.
     */
    children: ReactNode;
    /** What it says on hover, through the one hint system. A plain `title` is taken as the short hint. */
    hint?: string | HintEntry;
}

/**
 * The one way the instrument shows a state beside, or as, a label: the label
 * itself sits in a pill tinted by its status. There is no dot — a coloured
 * point with no words says nothing a performer can read from the stage, and a
 * dot beside a word only repeats it. Theme-agnostic: styled entirely via
 * semantic CSS variables, so it follows the active theme. No pulse or
 * animation (No-Surprise Rule).
 */
export function StatusPill({ status, className, children, hint, title, ...rest }: StatusPillProps) {
    const classes = ['oj-status-pill', `oj-status-pill--${status}`, className]
        .filter(Boolean)
        .join(' ');

    const entry: HintEntry | undefined =
        typeof hint === 'string' ? { hint } : hint ?? (title ? { hint: title } : undefined);

    const element = (
        <span className={classes} data-status={status} {...rest}>
            {children}
        </span>
    );
    return entry ? <Hint {...entry}>{element}</Hint> : element;
}
