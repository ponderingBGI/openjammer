/**
 * The one button of an `audio.player`, and its song's tempo as the set's.
 *
 * Where nothing plays yet, the song leads: the transport, made with an empty
 * song where the patch has none, takes its tempo (unless somebody set one, or
 * other programs play in time with it) and begins to play, and the
 * press follows in the same breath, so the first beat of the song is the first beat of the set.
 * While a transport plays, the press waits for its line there
 * (`core/oj/host/audio.player/README.md`).
 */

import type { CoreGraphBinding } from './coreGraph';
import { tempoIsShared } from './coreClock';
import type { CoreAnswer, CoreSession } from './CoreSession';
import { holdCoreSound, useCoreLive } from './coreLiveStore';
import { rollCoreTransport, setCoreTempo, transportRolling, useCoreTransport } from './coreTransport';
import { formatNumber } from './protocol';
import { phraseBegins } from './songGrid';
import { beginSong } from '../song/beginSong';
import { songTransportDriven, useArrangementStore } from '../store/arrangementStore';

/** The bars a new tempo takes while something plays, in beats. */
const GLIDE = 16;
/** How long after an edit the engine surely plays it, in milliseconds. */
const LANDED = 200;
/** How long a transport just made may take to say where it is, in milliseconds. */
const MADE = 2000;

/**
 * Make a tempo the patch's: at once while its transport stands, over four bars
 * (or `beats`) while it plays. `aside` is one the app takes by itself, which is
 * no step of undo: a tempo that others share is not the app's to take. A song
 * whose tempo changes keeps its own, unless somebody asks for this one `byHand`:
 * then all of it is as much faster or slower as makes it this one here. One that
 * a song brings by itself is `given`: the next song that begins the set brings its own.
 */
export async function takeTempo(binding: CoreGraphBinding, bpm: number, { beats = GLIDE, aside = false, byHand = false, given = false }: { beats?: number; aside?: boolean; byHand?: boolean; given?: boolean } = {}): Promise<boolean> {
    const view = useCoreTransport.getState();
    const { node, status } = view;
    if (useArrangementStore.getState().arrangement?.tempos) return byHand && bpm > 0 && setCoreTempo(binding, bpm);
    if (!node || status?.map || !(bpm > 0) || (aside && tempoIsShared())) return false;
    if (status && Math.abs(status.bpm - bpm) < 0.001) return true;
    const glide = transportRolling(view) ? beats : 0;
    const before = binding.session.patch.nodes.get(node)?.sets.get('ramp') ?? null;
    const other = Number(before ?? 0) !== glide;
    const tempo = formatNumber(Math.round(bpm * 1000) / 1000);
    const taken = aside
        ? (await binding.applyEdit(() => [...(other ? [`set ${node}.ramp ${glide}`] : []), ...(given ? [`set ${node}.given ${tempo}`] : []), `set ${node}.bpm ${tempo}`], '', { record: false, together: true, aside })).ok
        : await binding.setInput(node, 'bpm', tempo, 'Take the song\'s tempo', { ...(other && { ramp: String(glide) }), ...(given && { given: tempo }) });
    // Every other change of tempo is as it was set to be.
    if (taken && other) setTimeout(() => void binding.applyEdit(() => [before === null ? `unset ${node}.ramp` : `set ${node}.ramp ${before}`], '', { record: false, aside }), LANDED);
    return taken;
}

/** Whether nobody chose the tempo the patch has: it is the one it was made with, or one a song gave it. */
function isGiven({ session }: CoreGraphBinding): boolean {
    const sets = session.patch.nodes.get(useCoreTransport.getState().node ?? '')?.sets;
    const tempo = (input: string) => Number(sets?.get(input) ?? 120);
    return tempo('bpm') === tempo('given');
}

/** Whether a press would begin the set: the transport stands, or is made for it, and the song is to be in time with it. */
export function beginsSet(follow: boolean): boolean {
    const view = useCoreTransport.getState();
    return follow && (view.node !== null || songTransportDriven()) && !transportRolling(view);
}

/** Begin an empty song where the patch has no transport yet, as Play does. Resolves to whether there is one, once it says where it stands. */
export async function haveTransport(): Promise<boolean> {
    const there = () => useCoreTransport.getState().status !== null;
    if (there()) return true;
    if (!useCoreTransport.getState().node) beginSong();
    return new Promise((resolve) => {
        const done = (made: boolean) => { off(); clearTimeout(late); resolve(made); };
        const late = setTimeout(() => done(false), MADE);
        const off = useCoreTransport.subscribe(() => { if (there()) done(true); });
        if (there()) done(true);
    });
}

export interface PlayerSaid {
    bpm: number;
    on: boolean;
    follow: boolean;
}

/** Press a player's button. `bpm` is its song's own tempo, 0 when none is known, and `on` whether it plays or waits. `begins`: called right before the transport begins to play with it. */
export async function pressPlayer(binding: CoreGraphBinding, node: string, { bpm, on, follow, begins }: PlayerSaid & { begins?: () => void }): Promise<CoreAnswer> {
    const { session } = binding;
    const fire = (port: string) => session.fire(`${node}.${port}`);
    if (on) return fire('stop');
    if (!beginsSet(follow) || !(await haveTransport())) return withSound(session, () => fire('play'));
    // One that somebody set stays, and others who play in time with this have one already: the song goes along with it.
    if (!tempoIsShared() && isGiven(binding)) await takeTempo(binding, bpm, { given: true });
    const { node: transport, status } = useCoreTransport.getState();
    if (status) {
        const from = phraseBegins(status.position, status.meter[0]);
        // From the start of the phrase it stands in, where the song comes in too.
        if (status.position - from > 0.001) void session.transport(`seek ${formatNumber(from)}`, transport!);
    }
    begins?.();
    // Sent together, in this order: a start is not too late while the line it is for has just begun.
    const rolls = rollCoreTransport(session, true);
    const pressed = fire('play');
    const rolled = await rolls;
    return rolled.ok ? pressed : rolled;
}

/** Give the sound back where it is held, then do it: what is started is to be heard. */
function withSound(session: CoreSession, then: () => Promise<CoreAnswer>): Promise<CoreAnswer> {
    if (useCoreLive.getState().audio?.muted) void holdCoreSound(session, false);
    return then();
}
