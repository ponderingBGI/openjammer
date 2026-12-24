/**
 * Every song as loud as the others (auto gain): a player whose level nobody
 * set gets the one that brings its song to the same loudness, once the engine
 * has said how loud the song is. It is a level like any other from then on, on
 * the card and in the patch, and no step of undo. Another song on that player
 * gets its own; a level a person set stays, and so does every level of a
 * project that is opened.
 */

import type { CoreGraphBinding } from './coreGraph';
import { parseBlobRef } from './coreLive';
import { findSong, type FoundSong } from './coreSongs';
import { keptBars } from './keptName';
import { PLAYER } from './playsAtOnce';
import { settledOps } from './settledOps';

/** The loudness of a song in the set, in LUFS: beside it there is room for what is played. */
const LOUDNESS = -14;
/** The highest a song that is made louder may reach. */
const HIGHEST = 0.89;
const SILENCE = -70;
/** How long a song may take to be read, in milliseconds. */
const READS = 120_000;

/** The level that brings a song to the loudness of the others. A quiet one with high peaks stays as quiet as those ask for. */
export function levelFor({ loud, peak }: Pick<FoundSong, 'loud' | 'peak'>): number {
    if (!(loud < 0) || loud <= SILENCE) return 1;
    const level = 10 ** ((LOUDNESS - loud) / 20);
    return Number((level <= 1 ? level : Math.max(1, Math.min(level, HIGHEST / Math.max(peak, 1e-3), 4))).toFixed(3));
}

export function attachAutoGain(binding: CoreGraphBinding): () => void {
    const { session } = binding;
    /** The song each player was seen with. */
    let seen = new Map<string, string>();
    /** What is waited for: a player that is heard. */
    const offs = new Set<() => void>();
    let alive = true;

    const songs = () => new Map([...session.patch.nodes].flatMap(([node, { kind, sets }]) => (kind === PLAYER && sets.has('song') ? [[node, sets.get('song')!] as const] : [])));
    /** What a song is to have; null while it is not known. What was kept from a speaker is as loud as it was heard. */
    const wanted = async (song: string): Promise<number | null> => {
        const ref = parseBlobRef(song);
        if (!ref || keptBars(ref.name)) return 1;
        const found = await findSong(session, ref.hash, READS);
        return found && levelFor(found);
    };
    /** Resolves when the player is not heard, so that its level is no jump. */
    const quiet = (node: string) => new Promise<void>((resolve) => {
        if (session.values.get(`${node}.playing`) !== '1') return resolve();
        const off = session.on('value', (ref, value) => {
            if (ref !== `${node}.playing` || value === '1') return;
            off();
            offs.delete(off);
            resolve();
        });
        offs.add(off);
    });
    const give = async (node: string, song: string, before: string | undefined) => {
        const level = await wanted(song);
        const was = before === undefined ? null : await wanted(before);
        if (!alive || level === null) return;
        await session.watch(`${node}.playing`);
        await quiet(node);
        if (!alive) return;
        await binding.applyEdit(() => {
            const sets = session.patch.nodes.get(node)?.sets;
            const set = sets?.get('level');
            const own = set !== undefined && Number(set) !== was;
            return sets?.get('song') !== song || own || Number(set ?? 1) === level || session.patch.wires.has(`${node}.level`) ? null : [`set ${node}.level ${level}`];
        }, '', { record: false, aside: true });
    };
    const look = () => {
        const now = songs();
        for (const [node, song] of now) if (seen.get(node) !== song) void give(node, song, seen.get(node));
        seen = now;
    };
    const ops = settledOps(session, look);
    offs.add(ops.stop);
    offs.add(session.on('loaded', () => { seen = songs(); }));
    offs.add(session.on('op', (op, _line, echoOfEdit) => { if (op.op !== 'wire' && op.op !== 'unwire') ops.op(echoOfEdit); }));
    seen = songs();
    return () => {
        alive = false;
        for (const off of offs) off();
    };
}
