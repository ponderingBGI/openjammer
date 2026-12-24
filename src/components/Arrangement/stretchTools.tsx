/**
 * What a hand can do to a marked stretch of time, in the ring of tools. The ways
 * are those of a clip (`clipTools.tsx`); down and to the right it goes from the
 * song with its time, and up and to the right it goes round. The timeline itself
 * shows what would become of it.
 */

import { IconBin, IconDuplicate, IconFold, IconLoop, IconMute, IconScissors, IconSpeaker } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { deleteSelection, duplicateSelection, loopFromSelection, muteSelection, shiftSong, splitSelectedRange, takeTimeOut } from '../../song/editingActions';
import { deleteRange, splitRange } from '../../song/ops';
import { again, isSilenced, silenced } from '../../song/stretch';
import type { Arrangement } from '../../song/types';
import type { Verb } from '../../song/verbs';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { keysOf } from '../../store/keybindingsStore';
import type { RingTool } from '../Ring/ToolRing';

/** A gesture nobody goes on with is closed after some seconds (`arrangementStore.ts`); this one lasts as long as the hand is on the tool. */
const STILL_THERE_MS = 2000;

/** Show the song as it would be. */
function wouldBecome(verbs: Verb[]): () => void {
    const { beginGesture, previewGesture, abortGesture, isGestureOpen } = useArrangementStore.getState();
    if (!verbs.length || isGestureOpen()) return () => undefined;
    const gesture = beginGesture('Show');
    previewGesture(verbs);
    const beat = setInterval(() => previewGesture(verbs), STILL_THERE_MS);
    return () => {
        clearInterval(beat);
        if (isGestureOpen(gesture)) abortGesture();
    };
}

export function stretchTools(): RingTool[] {
    const { arrangement, mintId } = useArrangementStore.getState();
    const { timeRange } = useEditingContextStore.getState().viewports.arrangement.selection;
    if (!arrangement || !timeRange) return [];
    const { fromTick, toTick, trackIds } = timeRange;
    const silent = isSilenced(arrangement, timeRange);
    let stop: (() => void) | undefined;
    /** The tool is done to the song as it is, not as it was shown. */
    const tool = (one: Omit<RingTool, 'show'>, verbs?: (song: Arrangement) => Verb[]): RingTool => ({
        ...one,
        run: () => { stop?.(); one.run(); },
        ...(verbs && { show: () => (stop = wouldBecome(verbs(arrangement))) }),
    });
    return [
        tool({ id: 'loop', way: 45, icon: <IconLoop />, hint: { ...HINTS.stretchLoop, keys: keysOf('arrangement.loop') }, run: loopFromSelection }),
        tool({ id: 'duplicate', way: 90, icon: <IconDuplicate />, hint: { ...HINTS.stretchAgain, keys: keysOf('arrangement.duplicate') }, run: duplicateSelection }, (song) => again(song, timeRange, mintId)),
        tool({ id: 'fold', way: 135, icon: <IconFold />, hint: { ...HINTS.stretchOut, keys: keysOf('arrangement.deleteTime') }, run: takeTimeOut }, (song) => shiftSong(song, fromTick, fromTick - toTick)),
        tool({ id: 'remove', way: 180, icon: <IconBin />, hint: { ...HINTS.cardRemove, keys: keysOf('arrangement.delete') }, run: deleteSelection }, (song) => deleteRange(song, fromTick, toTick, trackIds, mintId).verbs),
        tool({ id: 'mute', way: 270, icon: silent ? <IconSpeaker /> : <IconMute />, hint: { ...(silent ? HINTS.clipUnmute : HINTS.clipMute), keys: keysOf('arrangement.muteClips') }, run: muteSelection }, (song) => silenced(song, timeRange, mintId)),
        tool({ id: 'split', way: 315, icon: <IconScissors />, hint: { ...HINTS.stretchCut, keys: keysOf('arrangement.split') }, run: splitSelectedRange }, (song) => splitRange(song, fromTick, toTick, trackIds, mintId).verbs),
    ];
}
