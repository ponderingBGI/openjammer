/** The transport's one gesture: the play button, and Space wherever the hands are. */

import { useArrangementStore } from '../store/arrangementStore';
import { showsInk } from '../song/playInk';
import { useCoreRuntime } from './coreRuntime';
import { nodesOf, readAllInsides } from './coreLoopers';
import type { CoreSession } from './CoreSession';
import { toggleCoreTransport, transportRolling, useCoreTransport } from './coreTransport';
import { DECKS, playersIn } from './decks';
import { bringIn } from './decksRun';
import { PLAYER, waitsForSong } from './playsAtOnce';
import { only } from './passes';

/** The player that Play is for: the song in front on the one Decks, or the only one with a song, where nothing else waits for Play. With two, a hand says which. */
function songToPlay(session: CoreSession): string | null {
    // A timeline with nothing on it is nothing to play.
    if (useArrangementStore.getState().arrangement?.tracks.some(({ clips }) => clips.length) || showsInk()) return null;
    const { patch, kinds, values } = session;
    const nodes = [...patch.nodes];
    const songs = nodes.flatMap(([node, { kind, sets }]) => (kind === PLAYER && sets.has('song') ? [node] : []));
    const decks = only(nodes.filter(([, { kind }]) => kind === DECKS));
    if (decks) {
        const front = Number(values.get(`${decks[0]}.front`) ?? 0);
        return only(playersIn(patch, decks[0], front).filter((player) => songs.includes(player))) ?? null;
    }
    return nodes.some(([, { kind }]) => waitsForSong(kinds.get(kind))) ? null : only(songs) ?? null;
}

const plays = async (session: CoreSession, player: string) => (await session.watch(`${player}.playing`)).lines.some(({ rest }) => rest === `${player}.playing 1`);

/** Stop every song that plays, inside groups too: without a transport it would go on by itself. */
async function stopSongs(session: CoreSession): Promise<void> {
    const asked = new Set<string>();
    const stop = () => Promise.all(nodesOf(session, (kind) => kind === PLAYER).map(async ({ path }) => {
        if (asked.has(path)) return;
        asked.add(path);
        if (await plays(session, path)) await session.fire(`${path}.stop`);
    }));
    // What is in sight stops now; what is inside a group not read yet, once it is read.
    await Promise.all([stop(), readAllInsides(session).then(stop)]);
}

/** Play or stop (`toggleCoreTransport`): Stop stops the songs with it, and Play plays the song that is there to play. */
export function playOrStop(session: CoreSession | null): void {
    const { binding } = useCoreRuntime.getState();
    const rolls = transportRolling(useCoreTransport.getState());
    if (session && rolls) void stopSongs(session);
    const song = session && binding && !rolls ? songToPlay(session) : null;
    if (!session || !binding || !song) return toggleCoreTransport(session);
    void plays(session, song).then((playing) => void (playing ? session.fire(`${song}.stop`) : bringIn(binding, song)));
}
