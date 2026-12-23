/**
 * What waits on the canvas where it will stand (`components/Addons/AddonAsks`):
 * dropped files that need an add-on (`dropFiles.ts`), and plugins on their way
 * (`dropPlugin.ts`, `morePlugins.ts`).
 */

import { create } from 'zustand';
import type { Position } from '../engine/types';
import type { CoreGraphBinding } from './coreGraph';
import type { Addon } from './protocol';

/** A file that was not taken, with why. */
export interface NotTaken {
    file: File;
    why: string;
}

/** What waits on the canvas for an answer or for the engine, or says why it was not taken. */
export interface AddonAsk {
    id: string;
    at: Position;
    holder: string | null;
    /** What it says of itself: the name of each. */
    names: readonly string[];
    /** The add-ons to add first. */
    needs: readonly Addon[];
    /** Make them nodes, once those are there. */
    place: (binding: CoreGraphBinding) => Promise<NotTaken[]>;
    /** `asking` waits for the person, `adding` for the engine; the others only say something and leave. */
    state: 'asking' | 'adding' | 'desktop' | 'unknown' | 'failed';
    why?: string;
    /** How much of it is fetched, from 0 to 1. */
    done?: number;
    /** Give up fetching it. */
    stop?: () => void;
}

export const useAddonAsks = create<{ asks: readonly AddonAsk[] }>(() => ({ asks: [] }));

let count = 0;

export function put(ask: Omit<AddonAsk, 'id'>): AddonAsk {
    const made = { ...ask, id: `ask-${++count}` };
    useAddonAsks.setState(({ asks }) => ({ asks: [...asks, made] }));
    return made;
}

export const change = (id: string, now: Partial<AddonAsk>) =>
    useAddonAsks.setState(({ asks }) => ({ asks: asks.map((ask) => (ask.id === id ? { ...ask, ...now } : ask)) }));

/** Take an ask off the canvas; what waited is let go. */
export const dismissAsk = (id: string) => useAddonAsks.setState(({ asks }) => ({ asks: asks.filter((ask) => ask.id !== id) }));

/** What is on its way by itself has nothing to place. */
export const nothing = async (): Promise<NotTaken[]> => [];
