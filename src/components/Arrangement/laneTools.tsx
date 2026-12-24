/**
 * What a hand can do to the tracks that are chosen, in the ring of tools on the
 * head of a lane. The ways are those of a card and a clip: right makes another,
 * down throws away, left makes it still.
 */

import { IconAutomation, IconBin, IconClose, IconDuplicate, IconGroup, IconMute, IconRecord, IconSpeaker, IconSteps, IconUngroup } from '@openjammer/oj-ui';
import { songId } from '../../core/coreSongNotes';
import { inWebCore } from '../../core/coreSwitch';
import { doubleTracks } from '../../core/trackLike';
import { HINTS } from '../../hints';
import { hearsOthers, isGroup } from '../../song/groups';
import { chosenTracks, deleteSelection } from '../../song/editingActions';
import { trackIsBound } from '../../song/trackBinding';
import type { ArrangementTrack } from '../../song/types';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { keysOf } from '../../store/keybindingsStore';
import { useTrackLaneViewStore } from '../../store/trackLaneViewStore';
import type { RingTool } from '../Ring/ToolRing';
import { wouldBe } from '../Ring/wouldBe';
import { canGroup, groupChosen, ungroupChosen } from './groupLanes';
import { showLine } from './automationLine';

/** Show the line a track's level follows, a new one when it has none, or put it away again. */
export function toggleAutomation(trackId: string): void {
    const store = useArrangementStore.getState();
    const track = store.arrangement?.tracks.find((item) => (item.id ?? item.ref) === trackId);
    const view = useTrackLaneViewStore.getState();
    if (!track) return;
    if (track.automation?.some((lane) => lane.id === view.automationLaneByTrack[trackId])) return view.showAutomationLane(trackId, null);
    const existing = track.automation?.[0]?.id;
    if (existing) return view.showAutomationLane(trackId, existing);
    showLine(track, undefined);
}

/** The chosen tracks there can be another of: what others go through, or stands beside the song, there is once. */
function toDouble(): ArrangementTrack[] {
    const tracks = useArrangementStore.getState().arrangement?.tracks ?? [];
    return chosenTracks().filter((track) => track.clips.length > 0 && !track.aside && !hearsOthers(tracks, track.id ?? track.ref));
}

/** Another of each track that is chosen, with the same clips and an instrument of its own. The new ones are chosen then. */
export function doubleChosen(): void {
    const trackIds = doubleTracks(toDouble().map((track) => songId(track.id ?? track.ref)));
    if (trackIds.length) useEditingContextStore.getState().setSelection('arrangement', { trackIds });
}

export function laneTools(): RingTool[] {
    const { arrangement, apply, armedTrackIds, armTrack } = useArrangementStore.getState();
    const tracks = chosenTracks();
    if (!arrangement || !tracks.length) return [];
    const ids = tracks.map((track) => track.id ?? track.ref);
    const [only] = tracks.length === 1 ? tracks : [];
    // What stands beside the song is moved and cut, and that is all.
    const beside = tracks.some((track) => track.aside);
    const bound = !beside && tracks.every((track) => trackIsBound(arrangement, track));
    const silent = tracks.every((track) => track.mute);
    const armed = armedTrackIds.includes(ids[0]!);
    // A page keeps what a microphone hears, and nothing of a recorder that a track starts.
    const deaf = only !== undefined && inWebCore() && !armed && arrangement.graph.nodes.some(({ ref, type }) => ref === only.ref && type === 'audio.recorder');
    const isOneGroup = only && isGroup(arrangement.tracks, ids[0]!);
    const canArm = only && !beside && !hearsOthers(arrangement.tracks, ids[0]!) && !deaf;
    const lanes = () => ids.flatMap((id) => document.querySelector<HTMLElement>(`.arrangement-track[data-track-id="${CSS.escape(id)}"]`) ?? []);

    const tools: (RingTool | false | undefined)[] = [
        isOneGroup
            ? { id: 'ungroup', way: 45, icon: <IconUngroup />, hint: { ...HINTS.cardUngroup, keys: keysOf('arrangement.ungroup') }, run: ungroupChosen }
            : canGroup() && { id: 'group', way: 45, icon: <IconGroup />, hint: { ...HINTS.laneGroup, keys: keysOf('arrangement.group') }, run: groupChosen },
        toDouble().length === tracks.length && { id: 'duplicate', way: 90, icon: <IconDuplicate />, hint: { ...HINTS.cardDuplicate, keys: keysOf('arrangement.duplicate') }, run: doubleChosen },
        canArm && { id: 'arm', way: 135, icon: <IconRecord />, hint: armed ? HINTS.laneDisarm : HINTS.laneArm, run: () => void armTrack(ids[0]!, !armed) },
        { id: 'remove', way: 180, icon: <IconBin />, hint: { ...HINTS.cardRemove, keys: keysOf('arrangement.delete') }, run: deleteSelection },
        bound && { id: 'mute', way: 270, icon: silent ? <IconSpeaker /> : <IconMute />, hint: silent ? HINTS.clipUnmute : HINTS.clipMute, run: () => apply(ids.map((trackId) => ({ kind: 'setTrackMute', trackId, mute: !silent }))) },
        bound && only && { id: 'automation', way: 315, icon: <IconAutomation />, hint: HINTS.laneAutomation, run: () => toggleAutomation(ids[0]!) },
    ];
    return tools.flatMap((tool) => (tool ? { ...tool, show: () => wouldBe(tool.id, lanes()) } : []));
}

/** What a hand can do to the line below a track, in the same ways: down throws it away, left makes it still. */
export function lineTools(laneId: string): RingTool[] {
    const { arrangement, apply } = useArrangementStore.getState();
    const track = arrangement?.tracks.find((item) => item.automation?.some((lane) => lane.id === laneId));
    const lane = track?.automation?.find((item) => item.id === laneId);
    if (!track || !lane) return [];
    const [off, smooth] = [lane.state === 'Off', lane.interp === 'Linear'];
    return [
        { id: 'interp', way: 90, icon: smooth ? <IconSteps /> : <IconAutomation />, hint: smooth ? HINTS.lineSteps : HINTS.lineSmooth, run: () => apply({ kind: 'setAutomationLaneInterp', laneId, interp: smooth ? 'Discrete' : 'Linear' }) },
        { id: 'remove', way: 180, icon: <IconBin />, hint: HINTS.cardRemove, run: () => apply({ kind: 'removeAutomationLane', laneId }) },
        { id: 'mute', way: 270, icon: off ? <IconSpeaker /> : <IconMute />, hint: off ? HINTS.lineOn : HINTS.lineOff, run: () => apply({ kind: 'setAutomationLaneState', laneId, state: off ? 'Play' : 'Off' }) },
        { id: 'automation', way: 315, icon: <IconClose />, hint: HINTS.linePutAway, run: () => useTrackLaneViewStore.getState().showAutomationLane(track.id ?? track.ref, null) },
    ];
}
