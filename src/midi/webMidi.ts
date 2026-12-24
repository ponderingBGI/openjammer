/** The browser's MIDI devices, once it was allowed: one access for the page, whatever is attached to it. */

import { logger } from '../utils/log';
import { useDevices } from './deviceStore';

const log = logger('midi');

interface Port {
    name: string | null;
    state?: string;
}

export interface WebInput extends Port {
    onmidimessage: ((event: { data: Uint8Array | null }) => void) | null;
}

export interface WebOutput extends Port {
    /** At `time`, as `performance.now()` counts, or at once. */
    send(bytes: Uint8Array, time?: number): void;
}

export interface WebMidi {
    inputs: ReadonlyMap<string, WebInput>;
    outputs: ReadonlyMap<string, WebOutput>;
    onstatechange: ((event: unknown) => void) | null;
}

let access: WebMidi | null = null;
/** Whether it was given without a person being asked: its devices were there before. */
let quiet = false;

export const webMidi = (): { access: WebMidi; quiet: boolean } | null => access && { access, quiet };

/** The names of the ports that are plugged in. */
export const pluggedIn = (ports: ReadonlyMap<string, Port>): string[] => [...new Set([...ports.values()].flatMap(({ name, state }) => (name && state !== 'disconnected' ? [name] : [])))];

/** The output of this name, while it is plugged in. */
export const webOutput = (name: string): WebOutput | undefined => [...access?.outputs.values() ?? []].find((output) => output.name === name && output.state !== 'disconnected');

/**
 * Ask the browser for its MIDI devices. Quiet where it was allowed before;
 * with `ask` false nothing is asked that a person would have to answer.
 */
export async function openWebMidi(ask = true): Promise<void> {
    if (access) return;
    const request = (navigator as Navigator & { requestMIDIAccess?: () => Promise<unknown> }).requestMIDIAccess;
    if (!request) {
        useDevices.setState({ access: 'none' });
        return;
    }
    if (!ask) {
        const allowed = await navigator.permissions?.query({ name: 'midi' as PermissionName }).then((status) => status.state === 'granted', () => false);
        if (!allowed) return;
    }
    try {
        access = (await request.call(navigator)) as WebMidi;
    } catch (error) {
        log.info(`the browser did not give its MIDI devices: ${error instanceof Error ? error.message : String(error)}`);
        useDevices.setState({ access: 'refused' });
        return;
    }
    quiet = !ask;
    useDevices.setState({ access: 'on', outputs: pluggedIn(access.outputs) });
}
