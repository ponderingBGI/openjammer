/** The transport's one gesture: the play button, and Space wherever the hands are. */

import { useArrangementStore } from '../store/arrangementStore';
import { showsInk } from '../song/playInk';
import { DEFAULT_PPQ } from '../song/time';
import { useCoreRuntime } from './coreRuntime';
import { parseBlobRef } from './coreLive';
import { nodesOf, placeOf, readAllInsides } from './coreLoopers';
import type { CoreSession } from './CoreSession';
import { isRolling, toggleCoreTransport, transportRolling, useCoreTransport } from './coreTransport';
import { DECKS, isKept, playersIn, rowOf } from './decks';
import { bringIn } from './decksRun';
import { PLAYER, waitsForSong } from './playsAtOnce';
import { only } from './passes';
import { formatNumber } from './protocol';
import { phraseBegins } from './songGrid';
import { songsComing } from './songsAlong';

/** How long the transport may take to roll once Play was pressed, in milliseconds. */
const ROLLS = 5000;
/** A transport that stands no further behind a line than this was meant to stand on it, in beats. */
const LATE = 0.5;

/** The songs that the last Stop stopped, by their paths, whether a Play waits to begin them again, and those the last Play began. */
const stopped = { session: null as CoreSession | null, songs: new Set<string>(), waits: false, begun: new Set<string>() };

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

/** What an output of a node says now, 0 when it says nothing. */
async function ask(session: CoreSession, ref: string): Promise<number> {
    const { lines } = await session.watch(ref);
    return Number(lines.map(({ rest }) => rest.split(' ')).find(([of]) => of === ref)?.[1] ?? 0);
}
const plays = async (session: CoreSession, player: string) => (await ask(session, `${player}.playing`)) > 0;

/** Stop every song that plays, inside groups too: without a transport it would go on by itself. */
async function stopSongs(session: CoreSession): Promise<void> {
    // Those that a Play has not begun yet are still to come back.
    if (stopped.session !== session || !stopped.waits) stopped.songs = new Set();
    stopped.session = session;
    const { songs, begun } = stopped;
    const asked = new Set<string>();
    const stop = () => Promise.all(nodesOf(session, (kind) => kind === PLAYER).map(async ({ path }) => {
        if (asked.has(path)) return;
        asked.add(path);
        const [sounds, waits] = await Promise.all([plays(session, path), begun.has(path) ? ask(session, `${path}.waiting`) : 0]);
        if (sounds || waits) songs.add(path);
        if (!sounds) return;
        await session.fire(`${path}.stop`);
    }));
    // What is in sight stops now; what is inside a group not read yet, once it is read.
    await Promise.all([stop(), readAllInsides(session).then(stop)]);
}

/**
 * Go to the start of the phrase where the songs come in, or they would wait for
 * the next one in silence. A place somebody chose in a timeline that has
 * something stays: there it is only taken back by what the page was late.
 */
function toPhrase(session: CoreSession): void {
    const { node, status } = useCoreTransport.getState();
    if (!node || !status) return;
    const { arrangement, seek } = useArrangementStore.getState();
    const from = phraseBegins(status.position, status.meter[0]);
    const late = status.position - from;
    if (late < 0.001 || (late >= LATE && (showsInk() || arrangement?.tracks.some(({ clips }) => clips.length)))) return;
    if (arrangement) seek(Math.round(from * (arrangement.ppq ?? DEFAULT_PPQ)));
    else void session.transport(`seek ${formatNumber(from)}`, node);
}

/** Whether the timeline has this song. */
function lies(hash: string): boolean {
    const { tracks = [], sources = {} } = useArrangementStore.getState().arrangement ?? {};
    return tracks.some(({ clips }) => clips.some(({ sourceId }) => { const source = sources[sourceId]; return source?.kind === 'audio' && source.assetId === hash; }));
}

/** Whether a song that was stopped is to begin again: not one the timeline has by now, nor one whose row on a Decks is not heard any more. Under a loop in front that was kept its song goes on. */
async function comesBack(session: CoreSession, path: string): Promise<boolean> {
    const place = placeOf(session, path);
    const song = parseBlobRef(place?.patch.nodes.get(place.node)?.sets.get('song') ?? '');
    if (!place || !song || lies(song.hash)) return false;
    const { patch, node, before } = place;
    const on = rowOf(patch, node);
    if (!on) return true;
    const [front, coming] = await Promise.all(['front', 'coming'].map((port) => ask(session, `${before}${on.decks}.${port}`)));
    return on.row === front || on.row === coming || playersIn(patch, on.decks, front!).some((player) => isKept(patch, player));
}

/** Begin again what Stop stopped, once the transport rolls: inside a group and beside a timeline too, but not what the timeline has by now. */
async function playAgain(session: CoreSession, but: string | null): Promise<void> {
    if (stopped.session !== session) return;
    const { songs } = stopped;
    const there = new Set(nodesOf(session, (kind) => kind === PLAYER).map(({ path }) => path));
    for (const path of songs) if (path === but || !there.has(path)) songs.delete(path);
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
    // What was played to a song takes it into the timeline.
    await songsComing()?.catch(() => {});
    const back = (await Promise.all([...songs].map(async (path) => ((await comesBack(session, path)) ? [path] : [])))).flat();
    stopped.waits = false;
    // Stopped again before it began.
    if (!rolls || stopped.songs !== songs || !transportRolling(useCoreTransport.getState())) return;
    for (const path of back) void session.fire(`${path}.play`);
    stopped.begun = new Set(back);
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
