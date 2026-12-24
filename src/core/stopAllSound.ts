/**
 * "Panic": the song, the loops, the players and every note that hangs stop at once. A
 * keyboard whose cable falls out in the middle of a chord never says that its
 * keys came up; this says it for every keyboard, inside groups too. Not an
 * edit: nothing is written and nothing goes into undo, and the next key plays.
 */

import { useArrangementStore } from '../store/arrangementStore';
import { PLAYABLE_KINDS } from './coreKeys';
import { heldLoopers, LOOPER_KIND, nodesOf, readAllInsides, type Loopers } from './coreLoopers';
import { rollCoreTransport, useCoreTransport } from './coreTransport';
import { PLAYER } from './playsAtOnce';
import type { CoreAnswer, CoreSession } from './CoreSession';

/** What goes on with no hand on it and no transport, and the trigger that stops it. */
const STOPS: Readonly<Record<string, string>> = { [LOOPER_KIND]: 'pause', [PLAYER]: 'stop' };

/** Says what the engine refused, or nothing. */
export async function stopAllSound(session: Loopers & CoreSession): Promise<string[]> {
    const song = useArrangementStore.getState();
    const { node, alone } = useCoreTransport.getState();
    if (song.isPlaying) song.stop();
    // What is in sight stops now; what is inside a group not read yet, once it is read.
    const stopped = new Set(heldLoopers(session));
    const answers: Promise<CoreAnswer>[] = [];
    // A patch that goes on by itself, with no transport to stop, is held as a whole until Play.
    if (node ? !song.isPlaying : alone) answers.push(rollCoreTransport(session, false));
    const quiet = () => {
        for (const id of nodesOf(session, (kind) => kind in STOPS || PLAYABLE_KINDS.has(kind))) {
            if (stopped.has(id.path)) continue;
            stopped.add(id.path);
            answers.push(id.kind in STOPS ? session.fire(`${id.path}.${STOPS[id.kind]}`) : session.note(`note ${id.path} off all`));
        }
    };
    quiet();
    await readAllInsides(session);
    quiet();
    return (await Promise.all(answers)).flatMap((answer) => (answer.ok || answer.gone ? [] : answer.reasons));
}
