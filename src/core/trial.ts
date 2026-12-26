/**
 * An instrument under the person's keys before it is in the song (`trial` in
 * core/docs/service.md): what they look at in the search is what their
 * keyboard plays, and nothing of it is written or recorded. An engine that
 * has no such request, as the one in the page, leaves the keys as they were.
 */

import { create } from 'zustand';
import { speakerLevel } from './audition';
import { DRUM_CHANNEL, type Heard } from '../midi/devices';
import type { CoreSession } from './CoreSession';
import { isInstrument } from './keyboardInHand';
import type { Kind } from './protocol';
import { DRUM_KITS, recordedOf } from './recorded';

/** The kind that is under the keys now. */
export const useTrial = create<{ kind: string | null }>(() => ({ kind: null }));

type Asks = Pick<CoreSession, 'request'>;

/** A sampler has no sound of its own yet, and a plugin takes a while to open. */
export const canTry = (kind: Kind | undefined): boolean =>
    Boolean(kind && isInstrument(kind) && !kind.plugin && kind.id !== 'audio.sampler' && kind.in.some(({ name }) => name === 'notes') && kind.out.some(({ name }) => name === 'audio'));

/** Whether a key that is struck goes to what is tried, and to nothing of the song: any key, and of a kit the pads too, as the engine has it. */
export function triesKey({ what, raw, channel }: Heard): boolean {
    const { kind } = useTrial.getState();
    return kind !== null && what === 'note' && raw > 0 && (channel !== DRUM_CHANNEL || DRUM_KITS.has(kind));
}

/** What was asked for last. The engine answers in turn, so what is asked last is what holds. */
let asked: string | null = null;

export async function tryKind(session: Asks, kind: string): Promise<void> {
    if (asked === kind) return;
    asked = kind;
    const sets = Object.entries(recordedOf(kind)?.sets ?? {}).map(([port, value]) => `${port}=${value}`);
    const words = ['trial', kind, ...(DRUM_KITS.has(kind) ? ['pads'] : []), `level=${speakerLevel().toFixed(3)}`, ...sets];
    const ok = await session.request(words.join(' ')).then((answer) => answer.ok, () => false);
    if (asked === kind) useTrial.setState({ kind: ok ? kind : null });
}

/** The keys play the song's own instruments again. */
export function leaveTrial(session: Asks): void {
    if (asked === null) return;
    asked = null;
    useTrial.setState({ kind: null });
    void session.request('trial off').catch(() => undefined);
}
