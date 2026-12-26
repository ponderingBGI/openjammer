/** The microphones of the project: whether they are on, and whether what they hear is meant for the song. */

import { useAskStore } from '../store/askStore';
import { graphToday } from '../steps/look';
import { useCoreRuntime } from './coreRuntime';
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
