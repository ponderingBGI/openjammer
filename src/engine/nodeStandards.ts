/**
 * Node Standards - Reusable patterns and utilities for node development
 *
 * This module provides standardized patterns for creating consistent, high-quality nodes.
 * Use these templates, validators, and utilities when building new nodes.
 *
 * @see docs/node-standards.md for full documentation
 * @see docs/creating-nodes.md for step-by-step guide
 */

import type { NodeCategory } from './types';

// ============================================================================
// Default Dimensions
// ============================================================================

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
