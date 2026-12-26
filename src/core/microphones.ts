/** The microphones of the project: whether they are on, and whether what they hear is meant for the song. */

import { create } from 'zustand';
import { useAskStore } from '../store/askStore';
import { useGraphStore } from '../store/graphStore';
import { graphToday } from '../steps/look';
import { useCoreRuntime } from './coreRuntime';
import type { CoreValueHub } from './coreValues';
import { AUDIO_IN_KIND, CORE_KIND_KEY } from './nodeKeys';

/** Of the project as it is now, whatever moment of it is looked at; those in groups too. */
const mics = (about?: string) => [...graphToday().nodes.values()].filter((node) => (node.data as Record<string, unknown>)[CORE_KIND_KEY] === AUDIO_IN_KIND && (!about || node.id === about));
const isOff = (node: { data: unknown }) => Number((node.data as { mute?: number }).mute ?? 0) >= 0.5;

/** Whether somebody talks with the assistant: what a microphone hears then is said to that, and is no part of the song. */
export const talksAside = (): boolean => {
    const { talk } = useAskStore.getState();
    return talk !== null && !talk.muted;
};

/** Whether one is on, of all there are or the one that is meant. */
export const micIsOn = (about?: string): boolean => mics(about).some((node) => !isOff(node));

/** Turn the microphones off, or on again: all of them, or the one that is meant. Off, one is neither heard nor kept. */
export function pressMic(about?: string): void {
    const { binding } = useCoreRuntime.getState();
    const on = micIsOn(about);
    for (const node of mics(about)) if (isOff(node) !== on) void binding?.setInput(node.id, 'mute', on ? '1' : '0', on ? 'Turn off the microphone' : 'Turn on the microphone');
}

/** From here on the sound card cuts off what it hears, which nothing after it can mend. */
const CLIPS = 0.99;
/** So long it is said after the last time, for a shout is short. */
const SAID_MS = 5_000;

/** The microphones that were too loud a moment ago. */
export const useTooLoud = create<ReadonlySet<string>>(() => new Set());

/** Watch how loud each microphone comes in. */
export function attachTooLoud(hub: Pick<CoreValueHub, 'subscribe'>): () => void {
    const watched = new Map<string, () => void>();
    const waits = new Map<string, ReturnType<typeof setTimeout>>();
    const set = (id: string, is: boolean) => {
        const now = useTooLoud.getState();
        if (now.has(id) !== is) useTooLoud.setState(new Set([...now].filter((one) => one !== id).concat(is ? id : [])), true);
    };
    const quiet = (id: string) => {
        clearTimeout(waits.get(id));
        waits.delete(id);
        set(id, false);
    };
    const look = () => {
        const here = new Set(mics().map(({ id }) => id));
        for (const [id, off] of watched) {
            if (here.has(id)) continue;
            off();
            quiet(id);
            watched.delete(id);
        }
        for (const id of here) if (!watched.has(id)) watched.set(id, hub.subscribe(`${id}.peak`, (said) => {
            if (!(Number(said) >= CLIPS)) return;
            set(id, true);
            clearTimeout(waits.get(id));
            waits.set(id, setTimeout(() => quiet(id), SAID_MS));
        }));
    };
    const off = useGraphStore.subscribe((now, before) => { if (now.nodes !== before.nodes) look(); });
    look();
    return () => {
        off();
        for (const [id, stop] of watched) {
            stop();
            quiet(id);
        }
    };
}
