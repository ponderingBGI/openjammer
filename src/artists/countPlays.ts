/**
 * Counts what is really heard: a song in a Player that reaches a speaker, on a
 * Decks only while its row is heard, and a song listened to in the library. It
 * looks every few seconds and adds what went by, off the way of the sound.
 */

import { heardOf, speakerLevel, useHearing } from '../core/audition';
import type { CoreSession } from '../core/CoreSession';
import { parseBlobRef } from '../core/coreLive';
import { useCoreLive } from '../core/coreLiveStore';
import type { CoreValueHub } from '../core/coreValues';
import { behind, rowOf } from '../core/decks';
import { PLAYER } from '../core/playsAtOnce';
import { addPlay, sayWho, usePlays, wordsId, type Who } from './plays';

const SPEAKER = 'audio.out';
/** How often it looks, and the longest it takes for one look: a page out of sight is slow, a computer asleep is not listening. In milliseconds. */
const [LOOKS, LONGEST] = [5000, 65_000];
/** So much is written down at once, in seconds, or what there is when it ends. */
const WRITES = 30;

/** What is listened to in the library, said by the row that was pressed: who made it, or the file of the project it is. */
type Listened = { who: Who } | { file: string };
let listened: { id: string; to: Listened } | null = null;
export function listensTo(id: string, to: Listened | null): void {
    listened = to && { id, to };
}

/** The songs that are heard now, each with its file's name where it is one of the project. */
export function songsHeard({ patch, values }: Pick<CoreSession, 'patch' | 'values'>): Map<string, string> {
    const heard = new Map<string, string>();
    const { audio } = useCoreLive.getState();
    if (audio?.muted || speakerLevel() === 0) return heard;
    const speakers = [...patch.nodes].flatMap(([node, { kind }]) => (kind === SPEAKER ? [behind(patch, `${node}.audio`)] : []));
    for (const [node, { kind, sets }] of patch.nodes) {
        if (kind !== PLAYER || values.get(`${node}.playing`) !== '1' || Number(sets.get('level') ?? 1) === 0) continue;
        const ref = parseBlobRef(sets.get('song') ?? '');
        if (!ref || !speakers.some((all) => all.has(node))) continue;
        const place = rowOf(patch, node);
        const said = place && ['front', 'coming'].map((port) => values.get(`${place.decks}.${port}`));
        if (said?.every((row) => row !== undefined) && !said.some((row) => Number(row) === place!.row)) continue;
        heard.set(ref.hash, ref.name);
    }
    return heard;
}

export function attachPlays(session: CoreSession, hub: CoreValueHub): () => void {
    /** Whether a Player plays is only said to whoever listens. */
    const watched = new Map<string, () => void>();
    const watch = () => {
        for (const [node, { kind }] of session.patch.nodes) {
            if (kind === PLAYER && !watched.has(node)) watched.set(node, hub.subscribe(`${node}.playing`, () => undefined));
        }
        for (const [node, off] of watched) {
            if (session.patch.nodes.get(node)?.kind === PLAYER) continue;
            off();
            watched.delete(node);
        }
    };
    const waiting = new Map<string, { seconds: number; file?: string }>();
    const add = (id: string, seconds: number, file?: string) => waiting.set(id, { seconds: (waiting.get(id)?.seconds ?? 0) + seconds, ...(file === undefined ? {} : { file }) });
    const write = (id: string) => {
        const { seconds, file } = waiting.get(id)!;
        waiting.delete(id);
        void addPlay(id, seconds, file);
    };
    let last = performance.now();
    const look = () => {
        const now = performance.now();
        const seconds = Math.min(now - last, LONGEST) / 1000;
        last = now;
        const heard = songsHeard(session);
        for (const [hash, file] of heard) add(hash, seconds, file);
        const { id } = useHearing.getState();
        const to = id !== null && listened?.id === id && heardOf() > 0 && speakerLevel() > 0 ? listened.to : null;
        const listens = to && ('who' in to ? wordsId(to.who) : id);
        if (to && listens) {
            if ('who' in to && !usePlays.getState().who.has(listens)) void sayWho(listens, to.who);
            add(listens, seconds, 'file' in to ? to.file : undefined);
        }
        for (const [one, { seconds: much }] of waiting) if (much >= WRITES || (one !== listens && !heard.has(one))) write(one);
    };
    const timer = setInterval(look, LOOKS);
    const leaves = () => { for (const id of [...waiting.keys()]) write(id); };
    window.addEventListener('pagehide', leaves);
    const offs = [
        session.on('loaded', watch),
        session.on('op', ({ op }) => { if (op === 'node' || op === 'del' || op === 'kind') watch(); }),
    ];
    watch();
    return () => {
        clearInterval(timer);
        window.removeEventListener('pagehide', leaves);
        leaves();
        for (const off of [...offs, ...watched.values()]) off();
    };
}
