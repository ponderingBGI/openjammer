/**
 * What is pressed on the cards that take in what they hear, a looper and a
 * recorder: record, stop, play and clear, the same by their buttons and by
 * their names in the field. A performer's gesture and no edit: nothing goes
 * into undo.
 */

import { openInputFor, type Unheard } from './coreInput';
import { LOOPER_KIND } from './coreLoopers';
import { useCoreRuntime } from './coreRuntime';
import type { CoreSession } from './CoreSession';
import { looperNow } from './looperTakes';
import { LOOPING } from './loopMemory';

export const RECORDER_KIND = 'audio.recorder';

export type Press = 'Record' | 'Stop' | 'Play' | 'Clear';

/** What the engine last said of the card, or that nothing goes on there. */
function now(kind: string, node: string): { takes: boolean; sounds: boolean; holds: boolean; state: number } {
    const hub = useCoreRuntime.getState().hub;
    if (kind === LOOPER_KIND && hub) {
        const { state, kept } = looperNow(hub, node);
        return { takes: state === LOOPING.waiting || state === LOOPING.firstTake || state === LOOPING.layer, sounds: state === LOOPING.playing, holds: kept > 0, state };
    }
    return { takes: Number(hub?.get(`${node}.recording`) ?? 0) >= 0.5, sounds: false, holds: false, state: 0 };
}

/** Whether a take is on its way into the card. */
export const takesNow = (kind: string, node: string): boolean => (kind === LOOPER_KIND || kind === RECORDER_KIND) && now(kind, node).takes;

/** Whether that press does something on such a card now. */
export function canPress(press: Press, kind: string, node: string): boolean {
    if (kind !== LOOPER_KIND && kind !== RECORDER_KIND) return false;
    const { takes, sounds, holds } = now(kind, node);
    switch (press) {
        case 'Record': return !takes;
        case 'Stop': return takes || sounds;
        case 'Play': return holds && !takes && !sounds;
        case 'Clear': return holds && !takes;
    }
}

export interface Pressed {
    /** What the engine refused, in its words. */
    refused: string[];
    /** Why the take has no microphone in it. */
    shut: Unheard | null;
}

/** The cards whose take waits for the browser, which still asks about the microphone. */
const opening = new Set<string>();

/** Press it. A closed microphone the card hears is opened first, or the take would be silent. */
export async function pressCard(session: CoreSession, press: Press, kind: string, node: string): Promise<Pressed> {
    const refused: string[] = [];
    if (opening.has(node)) return { refused, shut: null };
    let shut: Unheard | null = null;
    const asked = press === 'Record' ? openInputFor(session, node) : null;
    if (asked) {
        opening.add(node);
        shut = await asked.finally(() => opening.delete(node));
        if (shut?.silent) return { refused, shut };
    }
    for (const port of portsFor(press, kind, node)) {
        const answer = await session.fire(`${node}.${port}`);
        if (!answer.ok && !answer.gone) refused.push(...(answer.reasons.length ? answer.reasons : [`the engine refused to ${port}`]));
    }
    return { refused, shut };
}

function portsFor(press: Press, kind: string, node: string): string[] {
    if (press !== 'Record') return [press.toLowerCase()];
    if (kind === RECORDER_KIND) return ['start'];
    // A loop that stands is played, and recorded over.
    const { state } = now(kind, node);
    return state === LOOPING.stopped || state === LOOPING.held ? ['play', 'press'] : ['press'];
}
