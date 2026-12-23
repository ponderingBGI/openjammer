import type { NodeCategory } from './types';

/**
 * Whether a node of a category shows its category as the chip in its card's
 * header. A Picture card shows none: its title and its picture say what it is.
 */
export const CATEGORY_CHIP: Record<NodeCategory, boolean> = {
    input: true,
    instruments: true,
    effects: true,
    routing: true,
    output: true,
    utility: true,
    picture: false,
};
