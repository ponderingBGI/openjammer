/**
 * The one button of an `audio.player`, and its song's tempo as the set's.
 *
 * Where the patch has a transport that stands still, the song leads: the
 * transport takes its tempo and begins to play, and the press follows in the
 * same breath, so the first beat of the song is the first beat of the set.
 * While a transport plays, the press waits for its line there
 * (`core/oj/host/audio.player/README.md`).
 */

import type { CoreGraphBinding } from './coreGraph';
import type { CoreAnswer, CoreSession } from './CoreSession';
import { holdCoreSound, useCoreLive } from './coreLiveStore';
import { useCoreRuntime } from './coreRuntime';
import { parseBlobRef } from './coreLive';
import { findSong } from './coreSongs';
import { rollCoreTransport, toggleCoreTransport, transportRolling, useCoreTransport } from './coreTransport';
import { PLAYER, waitsForSong } from './playsAtOnce';
import { formatNumber } from './protocol';
import { useArrangementStore } from '../store/arrangementStore';
import { phraseBegins } from './songGrid';

/** The bars a new tempo takes while something plays, in beats. */
const GLIDE = 16;
/** How long after an edit the engine surely plays it, in milliseconds. */
const LANDED = 200;

/**
 * Make a tempo the patch's: at once while its transport stands, over four bars
 * (or `beats`) while it plays. `aside` is one the app takes by itself, which is
 * no step of undo.
 */
export async function takeTempo(binding: CoreGraphBinding, bpm: number, { beats = GLIDE, aside = false }: { beats?: number; aside?: boolean } = {}): Promise<boolean> {
    const view = useCoreTransport.getState();
    const { node, status } = view;
    if (!node || status?.map || !(bpm > 0)) return false;
    if (status && Math.abs(status.bpm - bpm) < 0.001) return true;
    const glide = transportRolling(view) ? beats : 0;
    const before = binding.session.patch.nodes.get(node)?.sets.get('ramp') ?? null;
    const other = Number(before ?? 0) !== glide;
    const tempo = formatNumber(Math.round(bpm * 1000) / 1000);
    const taken = aside
        ? (await binding.applyEdit(() => [...(other ? [`set ${node}.ramp ${glide}`] : []), `set ${node}.bpm ${tempo}`], '', { record: false, together: true, aside })).ok
        : await binding.setInput(node, 'bpm', tempo, 'Take the song\'s tempo', other ? { ramp: String(glide) } : {});
    // Every other change of tempo is as it was set to be.
    if (taken && other) setTimeout(() => void binding.applyEdit(() => [before === null ? `unset ${node}.ramp` : `set ${node}.ramp ${before}`], '', { record: false, aside }), LANDED);
    return taken;
}

/** Whether a press would begin the set: the transport stands, and the song is to be in time with it. */
export function beginsSet(follow: boolean): boolean {
    const view = useCoreTransport.getState();
    return follow && view.node !== null && !transportRolling(view);
}

/** Press a player's button. `bpm` is its song's own tempo, 0 when none is known, and `on` whether it plays or waits. */
export async function pressPlayer(binding: CoreGraphBinding, node: string, { bpm, on, follow }: { bpm: number; on: boolean; follow: boolean }): Promise<CoreAnswer> {
    const { session } = binding;
    const fire = (port: string) => session.fire(`${node}.${port}`);
    if (on) return fire('stop');
    if (!beginsSet(follow)) return withSound(session, () => fire('press'));
    await takeTempo(binding, bpm);
    const { node: transport, status } = useCoreTransport.getState();
    if (status) {
        const begins = phraseBegins(status.position, status.meter[0]);
        // From the start of the phrase it stands in, where the song comes in too.
        if (status.position - begins > 0.001) void session.transport(`seek ${formatNumber(begins)}`, transport!);
    }
    // Sent together, in this order: a start is not too late while the line it is for has just begun.
    const rolls = rollCoreTransport(session, true);
    const pressed = fire('press');
    const rolled = await rolls;
    return rolled.ok ? pressed : rolled;
}

/** Give the sound back where it is held, then do it: what is started is to be heard. */
function withSound(session: CoreSession, then: () => Promise<CoreAnswer>): Promise<CoreAnswer> {
    if (useCoreLive.getState().audio?.muted) void holdCoreSound(session, false);
    return then();
}

/** How long Play waits for a song to be read, in milliseconds. */
const READS = 6000;

/** The player that Play is for: the only one with a song, where nothing else waits for Play. With two, a hand says which. */
function loneDeck(session: CoreSession): string | null {
    if (useArrangementStore.getState().arrangement || !useCoreTransport.getState().node) return null;
    const nodes = [...session.patch.nodes];
    const [deck, ...more] = nodes.filter(([, { kind, sets }]) => kind === PLAYER && sets.has('song'));
    return deck && !more.length && !nodes.some(([, { kind }]) => waitsForSong(session.kinds.get(kind))) ? deck[0] : null;
}

/** Stop every song that plays: without a transport it would go on by itself. */
async function stopSongs(session: CoreSession): Promise<void> {
    const decks = [...session.patch.nodes].flatMap(([id, { kind }]) => (kind === PLAYER ? [id] : []));
    await Promise.all(decks.map(async (deck) => {
        const said = await session.watch(`${deck}.playing`);
        if (said.lines.some(({ rest }) => rest === `${deck}.playing 1`)) await session.fire(`${deck}.stop`);
    }));
}

/** The transport's one gesture (`toggleCoreTransport`): Stop stops the songs with it, and Play plays the song where a single one is all there is to play. */
export function playOrStop(session: CoreSession | null): void {
    const binding = useCoreRuntime.getState().binding;
    const deck = session && binding ? loneDeck(session) : null;
    if (!session || !binding || !deck) {
        if (session && transportRolling(useCoreTransport.getState())) void stopSongs(session);
        return toggleCoreTransport(session);
    }
    void (async () => {
        const said = await session.watch(`${deck}.playing`);
        const playing = said.lines.some(({ rest }) => rest === `${deck}.playing 1`);
        if (playing || transportRolling(useCoreTransport.getState())) {
            void rollCoreTransport(session, false);
            if (playing) await session.fire(`${deck}.stop`);
            return;
        }
        const { sets } = session.patch.nodes.get(deck)!;
        const hash = parseBlobRef(sets.get('song') ?? '')?.hash;
        const bpm = Number(sets.get('bpm') ?? 0) || (hash && (await findSong(session, hash, READS))?.bpm) || 0;
        await pressPlayer(binding, deck, { bpm, on: false, follow: Number(sets.get('follow') ?? 1) >= 0.5 });
    })();
}
