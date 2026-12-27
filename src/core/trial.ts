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
import type { CoreSession, PluginSound } from './CoreSession';
import { placeOf } from './families';
import { isInstrument, playedNow } from './keyboardInHand';
import { kindOf } from './passes';
import type { CoreModel } from './projection';
import type { Kind } from './protocol';
import { DRUM_KITS, recordedOf } from './recorded';

/** What is under the keys now (`trialId`), and whether the pads play it too. */
export const useTrial = create<{ kind: string | null; pads: boolean }>(() => ({ kind: null, pads: false }));

type Asks = Pick<CoreSession, 'request'>;

/** What an effect is heard on where they play nothing that can be tried. */
const ELSE = 'instrument.electric-piano';
/** What drives a sound makes it several times as loud: tried, it is as loud as what was heard before. */
const DRIVEN = 0.2;
/** The sounds of plugins are made to stand out, some at full scale. */
const MADE = 0.5;
/** What an input is set to that can be said in one word. */
const WORD = /^[\w:.+-]+$/;

/** A sampler has no sound of its own yet, and a plugin that is not here none at all. */
export const canTry = (kind: Kind | undefined): boolean =>
    Boolean(kind && isInstrument(kind) && kind.plugin?.installed !== false && kind.id !== 'audio.sampler' && kind.in.some(({ name }) => name === 'notes') && kind.out.some(({ name }) => name === 'audio'));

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

/** One of a plugin's own sounds, as `sounds` says where it is. */
export type OwnSound = Pick<PluginSound, 'file' | 'key'>;
/** What is tried, to tell it from what is tried next: its kind, and which of its sounds. */
export const trialId = (kind: string, sound?: OwnSound): string => (sound ? `${kind} ${sound.file} ${sound.key}` : kind);

/** What was asked for last. The engine answers in turn, so what is asked last is what holds. */
let asked: string | null = null;

/** `on` is what an effect is heard on, `sound` what a plugin plays of its own. */
export async function tryKind(session: Pick<CoreSession, 'request' | 'kinds'>, kind: string, { on, sound }: { on?: { kind: string; sets: string[] }; sound?: OwnSound } = {}): Promise<void> {
    const id = trialId(kind, sound);
    if (asked === id) return;
    asked = id;
    const { kind: played, sets } = on ?? { kind, sets: Object.entries(recordedOf(kind)?.sets ?? {}).map(([port, value]) => `${port}=${value}`) };
    const pads = DRUM_KITS.has(played);
    const one = session.kinds.get(kind);
    const down = one?.plugin ? MADE : one && on && placeOf(one) === 'effects/drive' ? DRIVEN : 1;
    const words = ['trial', played, ...(pads ? ['pads'] : []), `level=${(speakerLevel() * down).toFixed(3)}`, ...sets, ...(on ? ['through', kind] : []), ...(sound ? ['sound', JSON.stringify(sound.file), JSON.stringify(sound.key)] : [])];
    const ok = await session.request(words.join(' ')).then((answer) => answer.ok, () => false);
    if (asked === id) useTrial.setState({ kind: ok ? id : null, pads: ok && pads });
}

/** The keys play the song's own instruments again. */
export function leaveTrial(session: Asks): void {
    if (asked === null) return;
    asked = null;
    useTrial.setState({ kind: null, pads: false });
    void session.request('trial off').catch(() => undefined);
}
