/**
 * What the interface shows of the page's own project (`?core=web`): its name,
 * whether its edits reach the disk, its versions, the other projects, and
 * what the songs' sheets and the version list can do with them. Set by the engine
 * in the page (`webCore.ts`); empty otherwise. No imports beyond the store, so
 * the always-loaded shell reads it without pulling in the engine.
 */

import { create } from 'zustand';
import type { KeptSong } from '../sheetLook';

/**
 * `saved` and `saving` show nothing: saving is never the person's concern.
 * `unsaved` (storage refused or full) and `readonly` (open in another tab) show a pill.
 */
export type WebSaveState = 'saved' | 'saving' | 'unsaved' | 'readonly';

/** A version as the list shows it. */
export interface WebVersionRow {
    id: string;
    time: number;
    summary: string;
    more: number;
    name?: string;
    /** For a step back: the time of the version it went back to. */
    to?: number;
}

export interface WebProjectActions {
    /** A new project under a made-up name, which plays at once: keys, a synth and a speaker. Opened in this tab. */
    create(): Promise<void>;
    /** Open project `id` (a reload), once this one's edits are written; `commit`, asked right before the reload, may keep the page instead. */
    open(id: string, commit?: () => boolean): Promise<void>;
    rename(name: string): Promise<void>;
    /** Throw another project away: it is gone from the songs, and erased a month later. */
    throwAway(id: string): Promise<void>;
    bringBack(id: string): Promise<void>;
    /** Name a version, or take its name away with an empty one. */
    nameVersion(id: string, name: string): Promise<void>;
    /** Go back to a version; the step back is a version too. */
    back(id: string): Promise<void>;
    /** Bring the song this browser kept before into a new project, and open it. */
    importOld(): Promise<void>;
    /** A new project that starts from one of the page's examples, opened in this tab. */
    createFrom(example: string): Promise<void>;
    /** What is kept of project `id`, to draw it without opening it; null when there is nothing yet. */
    look(id: string): Promise<KeptSong | null>;
    lookAtExample(example: string): Promise<KeptSong>;
}

export interface WebProjectState {
    /** Which project this is; null until the page knows it, or when it keeps none. */
    id: string | null;
    /** The project's name; null until the page knows it, or when it keeps none. */
    name: string | null;
    save: WebSaveState | null;
    /** Why it cannot save, for a hover hint. */
    why?: string;
    /** The other projects, the last opened first. */
    recent: Array<{ id: string; name: string }>;
    /** Those thrown away that can be brought back, the last thrown first. */
    thrown: Array<{ id: string; name: string }>;
    /** The versions kept, newest first. */
    versions: WebVersionRow[];
    /** What the songs' sheets and the version list do; null when there is no storage to do it in. */
    actions: WebProjectActions | null;
    /** This browser kept a song before the core, not brought in yet. */
    oldSong: boolean;
    /** The examples a new project can start from. */
    examples: string[];
    /** Whether the page's own sound runs: a page that plays is not reloaded by an update. */
    sounding: boolean;
    /** Take the new version of the page, by a reload; null when there is none, or it is taken by itself. */
    update: (() => void) | null;
}

/** An example's file name as a person reads it: `loop-station` is `Loop station`. */
export const exampleTitle = (id: string): string => id.slice(0, 1).toUpperCase() + id.slice(1).replaceAll('-', ' ');

export const useWebProject = create<WebProjectState>(() => ({ id: null, name: null, save: null, recent: [], thrown: [], versions: [], actions: null, oldSong: false, examples: [], sounding: false, update: null }));
