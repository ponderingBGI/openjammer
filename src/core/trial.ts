/**
 * An instrument under the person's keys before it is in the song (`trial` in
 * core/docs/service.md): what they look at in the search is what their
 * keyboard plays, and nothing of it is written or recorded. An effect is
 * heard on what they play now. An engine that
 * has no such request, as the one in the page, leaves the keys as they were.
 */

import { create } from 'zustand';
import { speakerLevel } from './audition';
import { DRUM_CHANNEL, type Heard } from '../midi/devices';
import type { CoreSession } from './CoreSession';
import { placeOf } from './families';
import { isInstrument, playedNow } from './keyboardInHand';
import { kindOf } from './passes';
import type { CoreModel } from './projection';
import type { Kind } from './protocol';
import { DRUM_KITS, recordedOf } from './recorded';

/** The kind that is under the keys now, and whether the pads play it too. */
export const useTrial = create<{ kind: string | null; pads: boolean }>(() => ({ kind: null, pads: false }));

type Asks = Pick<CoreSession, 'request'>;

/** What an effect is heard on where they play nothing that can be tried. */
const ELSE = 'instrument.electric-piano';
/** What drives a sound makes it several times as loud: tried, it is as loud as what was heard before. */
const DRIVEN = 0.2;
/** What an input is set to that can be said in one word. */
const WORD = /^[\w:.+-]+$/;

/** A sampler has no sound of its own yet, and a plugin takes a while to open. */
export const canTry = (kind: Kind | undefined): boolean =>
    Boolean(kind && isInstrument(kind) && !kind.plugin && kind.id !== 'audio.sampler' && kind.in.some(({ name }) => name === 'notes') && kind.out.some(({ name }) => name === 'audio'));

/** Whether a key that is struck goes to what is tried, and to nothing of the song: any key, and of a kit the pads too, as the engine has it. */
export function triesKey({ what, raw, channel }: Heard): boolean {
    const { kind, pads } = useTrial.getState();
    return kind !== null && what === 'note' && raw > 0 && (channel !== DRUM_CHANNEL || pads);
}

/** An effect of the app: what a sound goes through. */
export const isEffect = (kind: Kind | undefined): boolean =>
    Boolean(kind && !kind.plugin && placeOf(kind).startsWith('effects/') && [kind.in, kind.out].every((ports) => ports.some(({ name, flow }) => name === 'audio' && flow === 'stream')));

/** The instrument an effect is heard on, as it is set: the chosen one, else what the keys play, else the one that came last. */
export function heardOn(model: CoreModel, chosen: string | undefined): { kind: string; sets: string[] } {
    const node = [chosen, playedNow(model), ...[...model.patch.nodes.keys()].reverse()].find((one) => one !== undefined && canTry(kindOf(model, one)));
    if (node === undefined) return { kind: ELSE, sets: [] };
    const { kind, sets } = model.patch.nodes.get(node)!;
    return { kind, sets: [...sets].filter(([, value]) => WORD.test(value)).map(([port, value]) => `${port}=${value}`) };
}

/** What was asked for last. The engine answers in turn, so what is asked last is what holds. */
let asked: string | null = null;

/** `on` is what an effect is heard on. */
export async function tryKind(session: Pick<CoreSession, 'request' | 'kinds'>, kind: string, on?: { kind: string; sets: string[] }): Promise<void> {
    if (asked === kind) return;
    asked = kind;
    const { kind: played, sets } = on ?? { kind, sets: Object.entries(recordedOf(kind)?.sets ?? {}).map(([port, value]) => `${port}=${value}`) };
    const pads = DRUM_KITS.has(played);
    const effect = on && session.kinds.get(kind);
    const driven = effect && placeOf(effect) === 'effects/drive';
    const words = ['trial', played, ...(pads ? ['pads'] : []), `level=${(speakerLevel() * (driven ? DRIVEN : 1)).toFixed(3)}`, ...sets, ...(on ? ['through', kind] : [])];
    const ok = await session.request(words.join(' ')).then((answer) => answer.ok, () => false);
    if (asked === kind) useTrial.setState({ kind: ok ? kind : null, pads: ok && pads });
}

/** The keys play the song's own instruments again. */
export function leaveTrial(session: Asks): void {
    if (asked === null) return;
    asked = null;
    useTrial.setState({ kind: null, pads: false });
    void session.request('trial off').catch(() => undefined);
}
