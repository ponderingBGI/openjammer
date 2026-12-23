/**
 * What a hand can do to the tracks that are chosen, in the ring of tools on the
 * head of a lane. The ways are those of a card and a clip: right makes another,
 * down throws away, left makes it still.
 */

import { IconAutomation, IconBin, IconDuplicate, IconGroup, IconMute, IconRecord, IconSpeaker, IconUngroup } from '@openjammer/oj-ui';
import { doubleTracks } from '../../core/coreSong';
import { songId } from '../../core/coreSongNotes';
import { inWebCore } from '../../core/coreSwitch';
import { HINTS } from '../../hints';
import { outputStageRefs } from '../../song/automation';
import { isGroup } from '../../song/groups';
import { chosenTracks, deleteSelection } from '../../song/editingActions';
import { trackRecordKind } from '../../song/recording';
import { trackIsBound } from '../../song/trackBinding';
import { useArrangementStore } from '../../store/arrangementStore';
import { keysOf } from '../../store/keybindingsStore';
import { useTrackLaneViewStore } from '../../store/trackLaneViewStore';
import type { RingTool } from '../Ring/ToolRing';
import { wouldBe } from '../Ring/wouldBe';
import { canGroup, groupChosen, ungroupChosen } from './groupLanes';

/** Show the line a track's level follows, a new one when it has none, or put it away again. */
export function toggleAutomation(trackId: string): void {
    const store = useArrangementStore.getState();
    const track = store.arrangement?.tracks.find((item) => (item.id ?? item.ref) === trackId);
    const view = useTrackLaneViewStore.getState();
    if (!track) return;
    if (track.automation?.some((lane) => lane.id === view.automationLaneByTrack[trackId])) return view.showAutomationLane(trackId, null);
    const existing = track.automation?.[0]?.id;
    if (existing) return view.showAutomationLane(trackId, existing);
    const laneId = store.mintId('lane');
    store.apply({ kind: 'addAutomationLane', trackId, index: 0, lane: { id: laneId, ref: outputStageRefs(track).gain, param: 0, points: [] } });
    view.showAutomationLane(trackId, laneId);
}

export function laneTools(): RingTool[] {
    const { arrangement, apply, armedTrackIds, armTrack } = useArrangementStore.getState();
    const tracks = chosenTracks();
    if (!arrangement || !tracks.length) return [];
    const ids = tracks.map((track) => track.id ?? track.ref);
    const [only] = tracks.length === 1 ? tracks : [];
    const bound = tracks.every((track) => trackIsBound(arrangement, track));
    const silent = tracks.every((track) => track.mute);
    const armed = armedTrackIds.includes(ids[0]!);
    // A page's engine takes no sound in for an armed track.
    const isOneGroup = only && isGroup(arrangement.tracks, ids[0]!);
    const canArm = only && !isOneGroup && !(trackRecordKind(arrangement, only) === 'audio' && inWebCore() && !armed);
    const ofSound = tracks.every((track) => track.clips.length > 0 && track.clips.every((clip) => arrangement.sources?.[clip.sourceId]?.kind === 'audio'));
    const lanes = () => ids.flatMap((id) => document.querySelector<HTMLElement>(`.arrangement-track[data-track-id="${CSS.escape(id)}"]`) ?? []);

    const tools: (RingTool | false | undefined)[] = [
        isOneGroup
            ? { id: 'ungroup', way: 45, icon: <IconUngroup />, hint: { ...HINTS.cardUngroup, keys: keysOf('arrangement.ungroup') }, run: ungroupChosen }
            : canGroup() && { id: 'group', way: 45, icon: <IconGroup />, hint: { ...HINTS.laneGroup, keys: keysOf('arrangement.group') }, run: groupChosen },
        ofSound && { id: 'duplicate', way: 90, icon: <IconDuplicate />, hint: HINTS.cardDuplicate, run: () => doubleTracks(ids.map((id) => songId(id))) },
        canArm && { id: 'arm', way: 135, icon: <IconRecord />, hint: armed ? HINTS.laneDisarm : HINTS.laneArm, run: () => void armTrack(ids[0]!, !armed) },
        { id: 'remove', way: 180, icon: <IconBin />, hint: { ...HINTS.cardRemove, keys: keysOf('arrangement.delete') }, run: deleteSelection },
        bound && { id: 'mute', way: 270, icon: silent ? <IconSpeaker /> : <IconMute />, hint: silent ? HINTS.clipUnmute : HINTS.clipMute, run: () => apply(ids.map((trackId) => ({ kind: 'setTrackMute', trackId, mute: !silent }))) },
        bound && only && { id: 'automation', way: 315, icon: <IconAutomation />, hint: HINTS.laneAutomation, run: () => toggleAutomation(ids[0]!) },
    ];
    return tools.flatMap((tool) => (tool ? { ...tool, show: () => wouldBe(tool.id, lanes()) } : []));
}
