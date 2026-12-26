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

import { isLooking } from '../steps/look';
import { useGraphStore } from '../store/graphStore';
import type { CoreSession } from './CoreSession';
import { changeAudio, useCoreAudioSettings } from './coreAudioSettings';
import { useCoreLive } from './coreLiveStore';
import { inWebCore } from './coreSwitch';
import { AUDIO_IN_KIND, CORE_KIND_KEY } from './nodeKeys';
import { TRACK_KIND } from './backstage';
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

/**
 * Hear the input for somebody who talks, with no card for it: not kept for the
 * next start, and shut again by what this gives, unless a card takes it by
 * then. Throws the engine's reason.
 */
export async function borrowInput(session: CoreSession): Promise<() => void> {
    if (useCoreLive.getState().input) return () => {};
    const name = chosen();
    const open = async (one: string) => {
        const { audio, input, answer } = await session.changeAudio('input', one);
        if (answer.ok && input) useCoreLive.setState({ audio, input, audioKnown: true });
        return answer.ok && input ? null : answer.reasons.join(' ') || 'No microphone found.';
    };
    const refused = name && name !== 'off' && !(await open(name)) ? null : await open('default');
    if (refused) throw new Error(refused);
    return () => {
        if ([...session.patch.nodes.values()].some(({ kind }) => kind === AUDIO_IN_KIND)) return;
        void session.changeAudio('input', 'off').then(({ audio, answer }) => answer.ok && useCoreLive.setState({ audio, input: null }), () => {});
    };
}

/** The nodes `start` leads to by `next`, itself included, through whatever stands in between. */
function reached(start: string, next: (node: string) => readonly string[]): Set<string> {
    const seen = new Set([start]);
    // A set goes on over what is added to it meanwhile.
    for (const at of seen) for (const one of next(at)) seen.add(one);
    return seen;
}

/** Why a take has no microphone in it, and whether there is nothing else in it either. */
export interface Unheard {
    why: string;
    silent: boolean;
}

/**
 * A person records with `node`: a microphone on its way is opened first, or the
 * take would be silent. Null where there is nothing to wait for, so that a take
 * begins with the finger. One that would come out of the speaker as it is sung
 * stays shut, for in a room it would howl: that one opens by its own string.
 */
export function openInputFor(session: CoreSession, node: string): Promise<Unheard | null> | null {
    if (useCoreLive.getState().input) return null;
    const { nodes, wires } = session.patch;
    const cables = [...wires].map(([to, from]) => [splitRef(from)[0], splitRef(to)[0]] as const);
    const before = (at: string) => cables.flatMap(([from, to]) => (to === at ? [from] : []));
    const after = (at: string) => cables.flatMap(([from, to]) => (from === at ? [to] : []));
    const isInput = (at: string) => nodes.get(at)?.kind === AUDIO_IN_KIND;
    const heard = reached(node, before);
    const inputs = [...heard].filter(isInput);
    if (!inputs.length) return null;
    const silent = [...heard].every((at) => isInput(at) || before(at).length > 0);
    const isAt = (at: string, input: string, value: number) => !wires.has(`${at}.${input}`) && Number(nodes.get(at)?.sets.get(input)) === value;
    // Muted, or a looper or a track that lets nothing through but what it recorded.
    const quiet: Record<string, string> = { 'audio.looper': 'dry', [TRACK_KIND]: 'monitor' };
    const stops = (at: string) => (isInput(at) ? isAt(at, 'mute', 1) : nodes.get(at)!.kind in quiet && isAt(at, quiet[nodes.get(at)!.kind]!, 0));
    const aloud = inputs.some((input) => [...reached(input, (at) => (stops(at) ? [] : after(at)))].some((at) => nodes.get(at)?.kind === 'audio.out'));
    if (aloud) return Promise.resolve({ why: 'The microphone is closed. Pluck its string to open it.', silent });
    return openInput(session).then((open) => (open ? null : { why: useCoreAudioSettings.getState().refused ?? 'The microphone did not open.', silent }));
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
        if (nodes.size === count || isLooking()) return;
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
