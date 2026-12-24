/** The transport's one gesture: the play button, and Space wherever the hands are. */

import { useArrangementStore } from '../store/arrangementStore';
import { showsInk } from '../song/playInk';
import { DEFAULT_PPQ } from '../song/time';
import { useCoreRuntime } from './coreRuntime';
import { parseBlobRef } from './coreLive';
import { looperSets, nodesOf, readAllInsides } from './coreLoopers';
import type { CoreSession } from './CoreSession';
import { isRolling, toggleCoreTransport, transportRolling, useCoreTransport } from './coreTransport';
import { DECKS, playersIn } from './decks';
import { bringIn } from './decksRun';
import { PLAYER, waitsForSong } from './playsAtOnce';
import { only } from './passes';
import { formatNumber } from './protocol';
import { phraseBegins } from './songGrid';
import { isSongAlong } from './songsAlong';

/** How long the transport may take to roll once Play was pressed, in milliseconds. */
const ROLLS = 5000;

/** The songs that the last Stop stopped, by their paths, and whether a Play waits to begin them again. */
const stopped = { session: null as CoreSession | null, songs: new Set<string>(), waits: false };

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
    // Those that a Play has not begun yet are still to come back.
    if (stopped.session !== session || !stopped.waits) stopped.songs = new Set();
    stopped.session = session;
    const { songs } = stopped;
    const asked = new Set<string>();
    const stop = () => Promise.all(nodesOf(session, (kind) => kind === PLAYER).map(async ({ path }) => {
        if (asked.has(path)) return;
        asked.add(path);
        if (!(await plays(session, path))) return;
        songs.add(path);
        await session.fire(`${path}.stop`);
    }));
    // What is in sight stops now; what is inside a group not read yet, once it is read.
    await Promise.all([stop(), readAllInsides(session).then(stop)]);
}

/**
 * Go to the start of the phrase where the songs come in, or they would wait for
 * the next one in silence. A place somebody chose in the timeline stays: there
 * it is only taken back by what the page was late.
 */
function toPhrase(session: CoreSession): void {
    const { node, status } = useCoreTransport.getState();
    if (!node || !status) return;
    const { arrangement, seek } = useArrangementStore.getState();
    const from = phraseBegins(status.position, status.meter[0]);
    const late = status.position - from;
    if (late < 0.001 || (late > 1 && arrangement?.tracks.some(({ clips }) => clips.length))) return;
    if (arrangement) seek(Math.round(from * (arrangement.ppq ?? DEFAULT_PPQ)));
    else void session.transport(`seek ${formatNumber(from)}`, node);
}

/** Begin again what Stop stopped, once the transport rolls: inside a group and beside a timeline too, but not what the timeline has by now. */
async function playAgain(session: CoreSession, but: string | null): Promise<void> {
    if (stopped.session !== session) return;
    const { songs } = stopped;
    const there = new Set(nodesOf(session, (kind) => kind === PLAYER).map(({ path }) => path));
    for (const path of songs) {
        const song = parseBlobRef(looperSets(session, path)?.get('song') ?? '');
        if (path === but || !there.has(path) || !song || isSongAlong(path, song.hash)) songs.delete(path);
    }
    if (!songs.size || stopped.waits) return;
    if (!but) toPhrase(session);
    stopped.waits = true;
    const rolls = await new Promise<boolean>((resolve) => {
        const look = () => { if (isRolling(useCoreTransport.getState().status?.state)) done(true); };
        const done = (rolls: boolean) => { off(); clearTimeout(late); resolve(rolls); };
        const late = setTimeout(() => done(false), ROLLS);
        const off = useCoreTransport.subscribe(look);
        look();
    });
    stopped.waits = false;
    // Stopped again before it began.
    if (!rolls || stopped.songs !== songs || !transportRolling(useCoreTransport.getState())) return;
    for (const path of songs) void session.fire(`${path}.play`);
    songs.clear();
}

/** Play or stop (`toggleCoreTransport`): Stop stops the songs with it, and Play plays the song that is there to play, and those that Stop stopped. */
export function playOrStop(session: CoreSession | null): void {
    const { binding } = useCoreRuntime.getState();
    const rolls = transportRolling(useCoreTransport.getState());
    if (session && rolls) void stopSongs(session);
    const song = session && binding && !rolls ? songToPlay(session) : null;
    if (!session || !binding || !song) {
        if (session && !rolls) void playAgain(session, null);
        return toggleCoreTransport(session);
    }
    void plays(session, song).then((playing) => {
        if (playing) return void session.fire(`${song}.stop`);
        void playAgain(session, song);
        void bringIn(binding, song);
    });
}
