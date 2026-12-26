import type { SurfaceId } from '../store/uiViewStore';
import type { KeyCombo } from '../store/keybindingsStore';

/** Where keys can mean something of their own: a place of the app, or inside a clip in the timeline. */
export type KeymapSurface = SurfaceId | 'pianoroll';
export type KeymapScope = 'text' | 'surface' | 'global';

export interface BindingEntry {
    actionId: string;
    /** Binding-set-local default for timeline actions not owned by the global catalogue. */
    defaultBinding?: KeyCombo;
    /**
     * Opt in to inside-out fall-through. A focused child surface (a clip one is
     * inside of, in the arrangement) reaches its enclosing surface set, but only the
     * entries flagged here are eligible there. Everything else is surface-local, so
     * an editor can never cut, mute or re-tool the document it is editing. Flag
     * only what is genuinely ambient: document history, transport, loop and marks,
     * the view and its grid, and the way out.
     */
    inherit?: boolean;
    /** About the song and not about what is chosen in the timeline: it answers while the hands are on the canvas too, the timeline open or not. */
    fromCanvas?: boolean;
    /** Asked before everything that has the same key, while nothing is held or open: what it is about was just done. */
    first?: boolean;
    guard?: (event: KeyboardEvent) => boolean;
    run: (event: KeyboardEvent) => boolean;
}

export interface BindingSet {
    id: string;
    scope: Exclude<KeymapScope, 'text'>;
    surface?: KeymapSurface;
    /**
     * ORDER IS THE TIEBREAKER, and it is the only one. `runSets` returns on the
     * FIRST entry whose combo matches, so when two entries in a set can match the
     * same keystroke, the earlier one wins outright and the later one is dead.
     * Put an entry where its precedence belongs, not where the diff is smallest.
     */
    entries: BindingEntry[];
}
