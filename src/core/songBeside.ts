/** What the speaker plays beside a microphone, for telling the song from who sings to it (`song/songAgain.ts`). */

import type { SongAgain } from '../song/songAgain';
import { Slowly } from '../song/songAgain';
import { TRACK_KIND } from './backstage';
import type { CoreSession } from './CoreSession';
import { outputCarriesSound } from './coreMixer';
import { AUDIO_IN_KIND } from './nodeKeys';
import { splitRef, type CoreDoc, type Kind } from './protocol';

const OUT_KIND = 'audio.out';
/** An input that only listens, as the one a duck is turned down by. */
const LISTENS = 'by';
/** More sounds than these are not listened to: then nothing can be told, and what is heard counts as sung. */
const MOST = 12;

/**
 * The outputs whose sounds together are the song without what `mic` hears now:
 * each as near to the speaker as no microphone is in it. A track plays what
 * was recorded, and lets what is heard now through: that one is `mine`.
 */
export function songBeside(patch: CoreDoc, mic: string, kinds: ReadonlyMap<string, Kind>): Map<string, { mine: boolean }> {
    const into = new Map<string, string[]>();
    const on = new Map<string, string[]>();
    for (const [to, from] of patch.wires) {
        const [node, port] = splitRef(to);
        const [source, output] = splitRef(from);
        if (port === LISTENS || !outputCarriesSound(patch, source, output, kinds)) continue;
        into.set(node, [...(into.get(node) ?? []), from]);
        on.set(source, [...(on.get(source) ?? []), node]);
    }
    const kindOf = (node: string) => patch.nodes.get(node)?.kind;
    const sung = new Set([...patch.nodes.keys()].filter((node) => kindOf(node) === AUDIO_IN_KIND));
    for (const node of sung) for (const next of on.get(node) ?? []) sung.add(next);

    const found = new Map<string, { mine: boolean }>();
    const left = [...patch.nodes.keys()].filter((node) => kindOf(node) === OUT_KIND);
    const seen = new Set(left);
    for (let node = left.pop(); node !== undefined; node = left.pop()) {
        for (const from of into.get(node) ?? []) {
            const [source] = splitRef(from);
            if (!sung.has(source)) found.set(from, { mine: false });
            else if (kindOf(source) === TRACK_KIND) {
                if (into.get(source)?.some((ref) => splitRef(ref)[0] === mic)) found.set(from, { mine: true });
            } else if (!seen.has(source)) {
                seen.add(source);
                left.push(source);
            }
        }
    }
    return found;
}

/** Listens to the song beside the microphones that are open. */
export class SongBeside {
    private readonly session: Pick<CoreSession, 'patch' | 'kinds' | 'tap'>;
    private readonly sounds = new Map<string, { sound?: Slowly; next?: number }>();
    private going: Promise<void> = Promise.resolve();

    constructor(session: Pick<CoreSession, 'patch' | 'kinds' | 'tap'>) {
        this.session = session;
    }

    /** Hear what was played since the last time, beside each of `mics`. */
    hear(mics: readonly string[]): Promise<void> {
        const { patch, kinds, tap } = this.session;
        const refs = new Set(mics.flatMap((mic) => [...songBeside(patch, mic, kinds).keys()]));
        if (refs.size > MOST) refs.clear();
        return (this.going = this.going.then(async () => {
            for (const ref of this.sounds.keys()) if (!refs.has(ref)) this.sounds.delete(ref);
            await Promise.all([...refs].map(async (ref) => {
                const one = this.sounds.get(ref) ?? {};
                this.sounds.set(ref, one);
                const piece = await tap.call(this.session, ref, one.next);
                if (!piece) return;
                one.next = piece.frame + piece.samples.length / piece.channels;
                one.sound ??= new Slowly(piece.rate);
                if (piece.samples.length) one.sound.hear(piece.frame, piece.samples, piece.channels);
            }));
        }));
    }

    /** What there is to compare with what `mic` heard, or null when some of it was not heard. */
    beside(mic: string): Parameters<SongAgain['look']>[0] | null {
        const songs = [...songBeside(this.session.patch, mic, this.session.kinds)].map(([ref, { mine }]) => ({ sound: this.sounds.get(ref)?.sound, mine }));
        return songs.length && songs.every((one): one is { sound: Slowly; mine: boolean } => one.sound !== undefined) ? songs : null;
    }
}
