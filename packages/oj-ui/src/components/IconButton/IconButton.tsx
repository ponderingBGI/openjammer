import { forwardRef } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Button } from '../Button/Button';
import type { HintEntry } from '../Hint/hintStore';
import './IconButton.css';

export type IconButtonVariant = 'ghost' | 'node';

export interface IconButtonProps
    extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> {
    /**
     * The glyph to render (an icon component or any node). Equivalent to
     * passing `children`; `icon` wins when both are given.
     */
    icon?: ReactNode;
    /**
     * Accessible name — REQUIRED. An icon-only control carries no text, so the
     * label is the only thing a screen reader has to go on; it becomes the
     * button's `aria-label`.
     */
    label: string;
    /**
     * Visual role. `ghost` (default) is the borderless toolbar/menu trigger;
     * `node` is the white-fill node button. Both read the theme's tokens.
     */
    variant?: IconButtonVariant;
    /** Toggled/armed state (e.g. an engaged toggle) — uses the success fill. */
    active?: boolean;
    /**
     * What it says on hover and focus. Defaults to `label` (with `keys`), so
     * every icon-only control names itself without a native `title`.
     */
    hint?: string | HintEntry;
    /** The shortcut shown in the hint, as written on the key ("Ctrl+Z"). */
    keys?: string;
}

/**
 * A square, single-glyph button. Composes {@link Button} with `iconOnly`, so it
 * inherits the hand-drawn ink border, hard offset feel, and press physics
 * (DESIGN.md §5) and stays theme-agnostic. Replaces the legacy `.toolbar-btn-icon`
 * and every ✕/close icon trigger. The required `label` keeps the control named
 * for assistive tech even though it shows no text.
 *
 * `forwardRef`, like {@link Button}: an icon-only control is exactly the kind a
 * menu, a popover or a confirm has to FOCUS or measure, and a component that
 * will not hand the caller its element forces the caller to fork it
 * (W5-P7-REVIEW claim 4). `...rest` still reaches the DOM unchanged.
 */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
    {
        icon,
        label,
        variant = 'ghost',
        active = false,
        children,
        className,
        hint,
        keys,
        title,
        ...rest
    },
    ref,
) {
    const entry: HintEntry =
        typeof hint === 'object' ? hint : { hint: hint ?? title ?? label, keys };
    const classes = ['oj-icon-btn', className].filter(Boolean).join(' ');

    return (
        <Button
            ref={ref}
            iconOnly
            variant={variant}
            active={active}
            aria-label={label}
            hint={entry}
            className={classes}
            {...rest}
        >
            {icon ?? children}
        </Button>
    );
});
