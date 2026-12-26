/**
 * The MIDI devices of this computer, as the page knows them: which are plugged
 * in, what was learned about each by touching it (kept on this computer), and
 * a way to hear every message, for the lights on a card. Messages do not go
 * through the store: a knob sends hundreds a second, and only its light moves.
 */

import { useMemo } from 'react';
import { create } from 'zustand';
import { PEDAL, readDoes } from './does';
import { controlName, deviceOf, keptName, nameMatches, playedPorts, portNamed, sameSource, shownName, type Control, type Device, type Drawing, type Heard } from './devices';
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
    /** In a page, the names of the outputs a `midi.out` can play; on the desktop the engine says them (`coreClock.ts`). */
    outputs: readonly string[];
    /** What was learned of a device, by {@link deviceKey}. */
    learned: Readonly<Record<string, readonly Control[]>>;
    /** What an agent drew of a device the library has no drawing of, by {@link deviceKey}; null when it did not know it. */
    drawn: Readonly<Record<string, Drawing | null>>;
    /** The control a hand is on, by node: it has an output however many the device has (`outputsOf`). */
    first: Readonly<Record<string, number>>;
    access: MidiAccess;
    /** Whether what is pressed on the screen stays held until a control is moved (`learnControls`). */
    learning: boolean;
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

export const useDevices = create<DevicesState>(() => ({ library: [], here: [], outputs: [], ...kept(), first: {}, access: 'unasked', learning: false }));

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

/** What a pointer is on now, a dial or a button: a control moved on a device while it is held is joined to it. */
let held: ({ node: string; port: string } | { button: string }) & { at: Element } | null = null;
/** Whether a pad was joined to it meanwhile: to let go of it is no press then. */
let joinedHeld = false;

export const heldDial = () => (held && 'port' in held ? held : null);
/** The button held, by the word for it (`does.ts`). */
export const heldButton = () => (held && 'button' in held ? held.button : null);

/** A pad was joined to what is held. A dial has a cable to show for it; a button answers with a nod. */
export function heldIsJoined(): void {
    joinedHeld = true;
    if (held && 'button' in held && !matchMedia('(prefers-reduced-motion: reduce)').matches) held.at.animate([{ transform: 'scale(1.3)' }, { transform: 'none' }], { duration: 260, easing: 'ease-out' });
    if (useDevices.getState().learning) wait(null);
}

/** Whether a pad was joined to what is held, or was held last: whoever held it wanted that, and nothing else. */
export const heldWasJoined = () => joinedHeld;

const noClick = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
};

/** While controls are learned: this waits for one, and what waited before does not. */
function wait(what: typeof held): void {
    held?.at.removeAttribute('data-waits');
    held = what;
    held?.at.setAttribute('data-waits', '');
}

/**
 * Learn controls with one hand: what is pressed on the screen, a dial or a
 * button, does nothing but wait for a control of a device, and then the next
 * one is pressed. Without it, it is held while the control is moved.
 */
export function learnControls(on: boolean): void {
    if (useDevices.getState().learning === on) return;
    wait(null);
    useDevices.setState({ learning: on });
    document.documentElement.toggleAttribute('data-learning', on);
}

/** A pointer went down on something; it is held until the pointer comes up, wherever that is. */
function hold(what: NonNullable<typeof held>): void {
    joinedHeld = false;
    const { learning } = useDevices.getState();
    if (learning) wait(what);
    else held = what;
    const letGo = (event: Event) => {
        if (!learning) held = null;
        window.removeEventListener('pointerup', letGo, true);
        window.removeEventListener('pointercancel', letGo, true);
        if (!joinedHeld && !learning) return;
        event.preventDefault();
        window.addEventListener('click', noClick, true);
        setTimeout(() => window.removeEventListener('click', noClick, true), 50);
    };
    window.addEventListener('pointerup', letGo, true);
    window.addEventListener('pointercancel', letGo, true);
}

/**
 * The controls that press the buttons on the screen, by the word for each, as
 * the cards of the devices plugged in keep them (`does.ts`).
 */
export function pressedBy(state: DevicesState, cards: Iterable<{ name?: unknown; does?: unknown }>): Record<string, string> {
    const by: Record<string, string> = {};
    for (const { name, does } of cards) {
        if (typeof name !== 'string' || typeof does !== 'string' || !state.here.some((port) => nameMatches(name, port))) continue;
        const controls = faceFor(state, name)?.controls ?? [];
        const printed = deviceOf(state.library, name)?.printed ?? {};
        for (const [word, source] of readDoes(does)) {
            const control = controls.find(([, , other]) => sameSource(other, source));
            if (control) by[word] = controlName(control);
            else if (source === PEDAL) by[word] = 'Pedal';
            else if (source in printed) by[word] = printed[source]!;
        }
    }
    return by;
}

/** A pointer is on a dial. Whether that is all it does: a dial that waits for a control is not turned. */
export function holdDial(node: string, port: string, at: Element): boolean {
    hold({ node, port, at });
    return useDevices.getState().learning;
}

/** A button says what it is with `data-press="loop"`: that is all it takes to be put on a pad. */
export function followButtons(): () => void {
    const down = (event: PointerEvent) => {
        const at = event.button === 0 && (event.target as Element).closest?.<HTMLElement>('[data-press]');
        if (!at) return;
        hold({ button: at.dataset.press!, at });
        if (!useDevices.getState().learning) return;
        event.preventDefault();
        event.stopPropagation();
    };
    window.addEventListener('pointerdown', down, true);
    return () => window.removeEventListener('pointerdown', down, true);
}

type Listener = (port: string, heard: Heard) => void;
const listeners = new Set<Listener>();

/** Whether a `midi.in` of this name hears a port that just spoke, of all that are plugged in. */
export const hearsPort = (name: string, port: string): boolean => portNamed(name, [...new Set([...useDevices.getState().here, port])]) === port;

/** Hear every control and key touched on any device. */
export function onHeard(listener: Listener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function tellHeard(port: string, heard: Heard): void {
    for (const listener of [...listeners]) listener(port, heard);
}
