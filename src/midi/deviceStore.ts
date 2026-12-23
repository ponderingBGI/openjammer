/**
 * The MIDI devices of this computer, as the page knows them: which are plugged
 * in, what was learned about each by touching it (kept on this computer), and
 * a way to hear every message, for the lights on a card. Messages do not go
 * through the store: a knob sends hundreds a second, and only its light moves.
 */

import { useMemo } from 'react';
import { create } from 'zustand';
import { deviceOf, keptName, playedPorts, shownName, type Control, type Device, type Drawing, type Heard } from './devices';
import { GAME_CONTROLLER } from './gamepads';
import { MINILAB_3 } from './minilab3';
import { faceOf, type Face } from './learn';

const KEPT = 'openjammer.devices';

/** What a page may do with MIDI: the desktop's engine opens it, a page asks the browser. */
export type MidiAccess = 'engine' | 'unasked' | 'on' | 'refused' | 'none';

export interface DevicesState {
    /** The devices OpenJammer knows by sight; empty until its chunk is read. */
    library: readonly Device[];
    /** The names of the ports plugged in now. */
    here: readonly string[];
    /** What was learned of a device, by {@link deviceKey}. */
    learned: Readonly<Record<string, readonly Control[]>>;
    /** What an agent drew of a device the library has no drawing of, by {@link deviceKey}; null when it did not know it. */
    drawn: Readonly<Record<string, Drawing | null>>;
    /** The control a hand is on, by node: it has an output however many the device has (`outputsOf`). */
    first: Readonly<Record<string, number>>;
    access: MidiAccess;
}

type Kept = Pick<DevicesState, 'learned' | 'drawn'>;

function kept(): Kept {
    try {
        const { learned, drawn } = JSON.parse(localStorage.getItem(KEPT) ?? '') as Partial<Kept>;
        return { learned: learned ?? {}, drawn: drawn ?? {} };
    } catch {
        return { learned: {}, drawn: {} };
    }
}

export const useDevices = create<DevicesState>(() => ({ library: [], here: [], ...kept(), first: {}, access: 'unasked' }));

let reading: Promise<readonly Device[]> | null = null;

/** The library, read once: it is no part of the page's first chunk. */
export function loadLibrary(): Promise<readonly Device[]> {
    reading ??= import('./library.json').then((module) => {
        const library = [...(module.default as unknown as readonly Device[]), MINILAB_3, GAME_CONTROLLER];
        useDevices.setState({ library });
        return library;
    });
    return reading;
}

/** What a device is kept under: the library's name for it, or its port's. */
export function deviceKey(library: readonly Device[], name: string): string {
    return deviceOf(library, name)?.id ?? keptName(name).toLowerCase();
}

function keep(now: Partial<Kept>): void {
    useDevices.setState(now);
    try {
        const { learned, drawn } = useDevices.getState();
        localStorage.setItem(KEPT, JSON.stringify({ learned, drawn }));
    } catch {
        // Storage is full or refused: it is learned again next time.
    }
}

/** Keep what was learned of a device. */
export const keepLearned = (key: string, controls: readonly Control[]) => keep({ learned: { ...useDevices.getState().learned, [key]: controls } });

/** Keep how an agent drew a device, or that it does not know it. */
export const keepDrawn = (key: string, drawing: Drawing | null) => keep({ drawn: { ...useDevices.getState().drawn, [key]: drawing } });

type Known = Pick<DevicesState, 'library' | 'learned' | 'drawn'>;

/** The face of the device a node hears by name, or null for one that hears any. */
export function faceFor(state: Known, name: string): Face | null {
    if (!name.trim()) return null;
    const key = deviceKey(state.library, name);
    return faceOf(deviceOf(state.library, name), shownName(name), state.learned[key] ?? [], state.drawn[key]);
}

/** {@link faceFor}, as a card follows it. */
export function useFace(name: string): Face | null {
    const library = useDevices((state) => state.library);
    const learned = useDevices((state) => state.learned);
    const drawn = useDevices((state) => state.drawn);
    return useMemo(() => faceFor({ library, learned, drawn }, name), [library, learned, drawn, name]);
}

/** The devices plugged in that a hand has touched and no one has drawn, or been asked to. */
export function undrawn({ library, learned, drawn, here }: DevicesState): string[] {
    return playedPorts(library, here).filter((port) => {
        const key = deviceKey(library, port);
        return deviceOf(library, port)?.height === undefined && !(key in drawn) && learned[key]?.length;
    });
}

/** The dial a pointer is on now: a control moved on a device while it is held is joined to it. */
let dial: { node: string; port: string } | null = null;

export const heldDial = () => dial;

/** A pointer went down on a dial; it is held until the pointer comes up, wherever that is. */
export function holdDial(node: string, port: string): void {
    dial = { node, port };
    const letGo = () => {
        dial = null;
        window.removeEventListener('pointerup', letGo, true);
        window.removeEventListener('pointercancel', letGo, true);
    };
    window.addEventListener('pointerup', letGo, true);
    window.addEventListener('pointercancel', letGo, true);
}

type Listener = (port: string, heard: Heard) => void;
const listeners = new Set<Listener>();

/** Hear every control and key touched on any device. */
export function onHeard(listener: Listener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function tellHeard(port: string, heard: Heard): void {
    for (const listener of [...listeners]) listener(port, heard);
}
