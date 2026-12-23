/**
 * What a hand can do to the clips that are chosen, in the ring of tools. The
 * ways are those of a card (`Canvas/cardTools.tsx`): right makes another, down
 * throws away, left makes it still, up and to the right goes inside.
 */

import { IconBin, IconDuplicate, IconInside, IconMute, IconScissors, IconSpeaker } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { chosenClips, deleteSelection, duplicateSelection, duplicateStep, muteSelection, splitSelectionAt } from '../../song/editingActions';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { keysOf } from '../../store/keybindingsStore';
import { useTrackLaneViewStore } from '../../store/trackLaneViewStore';
import type { RingTool } from '../Ring/ToolRing';
import { wouldBe } from '../Ring/wouldBe';

/** The tools for the chosen clips. `ticks`: where in the song the hand is, the best place for a cut first. */
export function clipTools(ticks: readonly number[]): RingTool[] {
    const { arrangement } = useArrangementStore.getState();
    const clips = chosenClips();
    if (!arrangement || !clips.length) return [];
    const { pxPerTick } = useEditingContextStore.getState().viewports.arrangement;
    const elements = (which: typeof clips) => which.flatMap(({ id }) => document.querySelector<HTMLElement>(`[data-clip-id="${CSS.escape(id)}"]`) ?? []);
    const cutAt = (tick: number) => clips.filter((clip) => !clip.locked && tick > clip.startTick && tick < clip.startTick + clip.lengthTick);
    const atTick = ticks.find((tick) => cutAt(tick).length) ?? -1;
    const cut = cutAt(atTick);
    const [only] = clips.length === 1 && arrangement.sources?.[clips[0]!.sourceId]?.kind === 'midi' ? clips : [];
    const track = only && arrangement.tracks.find((item) => item.clips.some((clip) => clip.id === only.id));
    const silent = clips.every((clip) => clip.mute);

    const tools: (RingTool | false | undefined)[] = [
        track && { id: 'inside', way: 45, icon: <IconInside />, hint: { hint: 'Go inside', keys: keysOf('arrangement.enter') }, run: () => useTrackLaneViewStore.getState().enterClip(track.id ?? track.ref, only.id) },
        { id: 'duplicate', way: 90, icon: <IconDuplicate />, hint: { ...HINTS.cardDuplicate, keys: keysOf('arrangement.duplicate') }, run: duplicateSelection, show: () => wouldBe('duplicate', elements(clips), () => duplicateStep() * pxPerTick) },
        { id: 'remove', way: 180, icon: <IconBin />, hint: { ...HINTS.cardRemove, keys: keysOf('arrangement.delete') }, run: deleteSelection, show: () => wouldBe('remove', elements(clips)) },
        { id: 'mute', way: 270, icon: silent ? <IconSpeaker /> : <IconMute />, hint: { ...(silent ? HINTS.clipUnmute : HINTS.clipMute), keys: keysOf('arrangement.muteClips') }, run: muteSelection, show: () => wouldBe('mute', elements(clips)) },
        cut.length > 0 && { id: 'split', way: 315, icon: <IconScissors />, hint: HINTS.splitHere, run: () => splitSelectionAt(atTick), show: () => wouldBe('split', elements(cut), (element) => (atTick - cut.find(({ id }) => id === element.dataset.clipId)!.startTick) * pxPerTick) },
    ];
    return tools.filter((tool): tool is RingTool => Boolean(tool));
}
