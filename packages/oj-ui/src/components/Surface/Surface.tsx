import type { ComponentPropsWithRef } from 'react';
import './Surface.css';

/** Visual depth of a surface. */
export type SurfaceElevation = 'raised' | 'overlay';
export type SurfaceRadius = 'md' | 'lg' | 'xl';

export interface SurfaceProps extends ComponentPropsWithRef<'div'> {
    /**
     * How far the surface lifts. `raised` is the default card depth and
     * `overlay` is for what stands over or beside the canvas.
     */
    elevation?: SurfaceElevation;
    /** Corner softness — maps to the radius token scale. Defaults to `lg`. */
    radius?: SurfaceRadius;
}

/**
 * The shared New DNA surface: node fill, a subtle hairline and one of two
 * semantic depth levels. Compose content via `children`.
 */
export function Surface({
    elevation = 'raised',
    radius = 'lg',
    className,
    ...rest
}: SurfaceProps) {
    const classes = [
        'oj-surface',
        `oj-surface--elevation-${elevation}`,
        `oj-surface--radius-${radius}`,
        className,
    ]
        .filter(Boolean)
        .join(' ');

    return <div className={classes} {...rest} />;
}
