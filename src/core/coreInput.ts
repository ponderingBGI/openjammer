/**
 * The sound input the patch hears, opened when a person asks for it: by adding
 * a card that takes one, by plucking the card's string, or by recording what a
 * card takes in. The engine has one
 * for the whole patch (`audio input`), which this browser or the desktop app
 * remembers.
 *
 * In a page the input is a microphone the browser watches over, so it is open
 * only while a card takes it, and opens by itself only where the person has
 * allowed that before.
 */

import { useGraphStore } from '../store/graphStore';
import type { CoreSession } from './CoreSession';
import { changeAudio, useCoreAudioSettings } from './coreAudioSettings';
import { useCoreLive } from './coreLiveStore';
import { inWebCore } from './coreSwitch';
import { AUDIO_IN_KIND, CORE_KIND_KEY } from './nodeKeys';
import { splitRef } from './protocol';

/** The input chosen in this browser: a name, or `off`. */
const CHOSEN = 'openjammer-input';

const chosen = (): string | null => (inWebCore() ? localStorage.getItem(CHOSEN) : useCoreAudioSettings.getState().remembered?.input ?? null);

/** Hear the input chosen last, or else the computer's own. Whether one is heard now. */
export async function openInput(session: CoreSession | null): Promise<boolean> {
    if (useCoreLive.getState().input) return true;
    const name = chosen();
    // The one from last time may be in another bag today.
    if (name && name !== 'off' && await changeAudio(session, 'input', name)) return true;
    return changeAudio(session, 'input', 'default');
}

/** Whether what `node` hears comes from the sound input, through whatever stands in between. */
function hearsInput({ patch }: CoreSession, node: string): boolean {
    const before = new Map<string, string[]>();
    for (const [to, from] of patch.wires) {
        const [target] = splitRef(to);
        before.set(target, [...(before.get(target) ?? []), splitRef(from)[0]]);
    }
    const seen = new Set([node]);
    // A set goes on over what is added to it meanwhile.
    for (const at of seen) {
        if (patch.nodes.get(at)?.kind === AUDIO_IN_KIND) return true;
        for (const from of before.get(at) ?? []) seen.add(from);
    }
    return false;
}

/**
 * A person records with `node`: a microphone on its way is opened first, or the
 * take would be silent. Null where there is nothing to wait for, so that a take
 * begins with the finger; else why it stays shut, if it does.
 */
export function openInputFor(session: CoreSession, node: string): Promise<string | null> | null {
    if (useCoreLive.getState().input || !hearsInput(session, node)) return null;
    return openInput(session).then((open) => (open ? null : useCoreAudioSettings.getState().refused));
}

/** Hear the input a person chose, or none (`off`). */
export async function chooseInput(session: CoreSession | null, name: string): Promise<void> {
    if (await changeAudio(session, 'input', name) && inWebCore()) localStorage.setItem(CHOSEN, name);
}

/** A person added a card: one that takes an input hears it at once. */
export function inputFor(kind: string, session: CoreSession): void {
    if (kind === AUDIO_IN_KIND) void openInput(session);
}

/** Whether this page may hear a microphone without asking. */
async function allowed(): Promise<boolean> {
    try {
        return (await navigator.permissions.query({ name: 'microphone' as PermissionName })).state === 'granted';
    } catch {
        return false;
    }
}

/** Open a page's input with its first card that takes one, and shut it with the last. */
export function attachPageInput(session: CoreSession): () => void {
    let taken = false;
    let count = -1;
    const look = () => {
        const { nodes } = useGraphStore.getState();
        if (nodes.size === count) return;
        count = nodes.size;
        const now = [...nodes.values()].some((node) => (node.data as Record<string, unknown>)[CORE_KIND_KEY] === AUDIO_IN_KIND);
        if (now === taken) return;
        taken = now;
        if (!now) {
            // Also one the browser still asks the person about: nothing is there to hear it.
            void changeAudio(session, 'input', 'off');
        } else if (chosen() !== 'off') void allowed().then((yes) => { if (yes && taken) void openInput(session); });
    };
    look();
    return useGraphStore.subscribe(look);
}
