import { useRef, useState } from 'react';
import type { ArrangementClip, Source } from '../../song/types';
import { useTrackLaneViewStore, type PitchRange } from '../../store/trackLaneViewStore';
import { clipBarSpan, clipGeometry, CLIP_NAME_HEIGHT, LANE_EDGE, NAMED_LANE, partInSight, shareBox, type Part, type Share } from './geometry';
import { ClipEffects } from './ClipEffects';
import { ClipPicture } from './ClipPicture';
import { useClipGesture } from './useClipGesture';
import { clipEdgeZone } from './pointerGestureLifetime';
import type { Timebase } from '../../song/time';
import { clipName } from '../../song/clipName';
import { pointBack } from '../../song/pointed';
import { ClipRoll } from './ClipRoll';
import { ClipSeams } from './ClipSeams';
import { ClipShapeView } from './ClipShapeView';
import { gainHeight, gainLabel } from './clipShape';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { Hint } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';

/** The roll at the end of a clip shows only where there is room to pull it out. */
const ROLL_ROOM_PX = 20;
/** The least a clip is for the names of its effects, and what they leave of it to the badge of its takes. */
const EFFECTS_ROOM_PX = 56;
const TAKE_PX = 52;
/** The least a clip is for a line across it that says how loud it is. */
const LEVEL_ROOM = { width: 40, height: 24 };

/** The grip and the words of a clip's line stand where the hand is: the middle of a long clip is out of sight. */
const atHand = (event: React.PointerEvent<HTMLElement>) => event.currentTarget.style.setProperty('--hand', `${Math.round(event.clientX - event.currentTarget.getBoundingClientRect().left)}px`);

export function ClipView({
    clip,
    source,
    trackName,
    range,
    pxPerTick,
    laneHeight,
    selected,
    faulted = false,
    take,
    onSelect,
    trackId,
    onEnter,
    beside = false,
    above,
    below,
    timebase,
    sight,
    until,
    share,
}: {
    clip: ArrangementClip;
    source: Source;
    trackName: string;
    range: PitchRange;
    pxPerTick: number;
    laneHeight: number;
    selected: boolean;
    /** The plugin that plays this track stopped: the clip says so. */
    faulted?: boolean;
    /** Which of how many takes it is, where there are others. */
    take?: { at: number; of: number };
    onSelect: (event: React.PointerEvent, phase: 'press' | 'release') => void;
    trackId: string;
    /** Go inside, where the hand is; not for a sound. */
    onEnter?: (atTick: number) => void;
    /** The clip next to it in the lane is open: it stands back, and a press goes into it. */
    beside?: boolean;
    /** What stands above the notes of the lane, the strip of a name, and below them while a clip in it is open. */
    above: number;
    below?: number;
    timebase: Timebase;
    /** What of the lane is in sight, in pixels from its start. */
    sight: Part;
    /** Where the next clip of the lane begins, in ticks: as far as this one can be pulled out. */
    until: number;
    /** Its part of the lane's height, where other sounds are heard with it. */
    share?: Share;
}) {
    const geometry = clipGeometry(clip.startTick, clip.lengthTick, 0, pxPerTick);
    const { top, height } = shareBox(laneHeight, share);
    const [pulling, setPulling] = useState(false);
    const takesOpen = useTrackLaneViewStore((state) => state.takesByTrack[trackId] === true);
    const noteCount = source.kind === 'midi' ? source.notes.length : 0;
    const { startBar, endBar } = clipBarSpan(timebase, clip.startTick, clip.lengthTick);
    // A stopped plugin is said in the strip of the name.
    const name = clipName(clip, source, trackName) ?? (faulted ? trackName : undefined);
    const named = name !== undefined && geometry.width >= 36 && height + 2 * LANE_EDGE >= NAMED_LANE;
    const zone = clipEdgeZone(geometry.width);
    const strip = named ? CLIP_NAME_HEIGHT : 0;
    const gesture = useClipGesture(clip, trackId, pxPerTick, geometry.width, height, onSelect, height - strip);
    const levelled = !beside && geometry.width >= LEVEL_ROOM.width && height - strip >= LEVEL_ROOM.height;
    // Asked at the press: the clip holds the pointer after it, so a click is the clip's own wherever it was.
    const pressedLevel = useRef(false);
    /** The hand that marks a stretch of time is the surface's: it goes on over other lanes. With Ctrl or Alt a press is for the clip wherever it is. */
    const marksTime = (event: React.PointerEvent) => {
        const { tool, selection } = useEditingContextStore.getState().viewports.arrangement;
        return tool === 'select' && !event.ctrlKey && !event.metaKey && !event.altKey && (!event.shiftKey || selection.timeRange !== null) && (event.target as Element).closest('.arrangement-clip__time') !== null;
    };
    const enter = (event: React.MouseEvent) => onEnter?.(clip.startTick + (event.clientX - event.currentTarget.getBoundingClientRect().left) / pxPerTick);
    // A clip of sound is played through its fades: they are drawn and edited over it.
    const shaped = source.kind === 'audio';
    const rolls = !clip.locked && !beside && !gesture.dragging && (pulling || (until - clip.startTick - clip.lengthTick) * pxPerTick >= ROLL_ROOM_PX);
    return (
        <>
        <button
            type="button"
            className={`arrangement-clip${selected ? ' is-selected' : ''}${clip.mute ? ' is-muted' : ''}${clip.locked ? ' is-locked' : ''}${faulted ? ' is-faulted' : ''}${beside ? ' is-beside' : ''}${gesture.dragging === 'move' ? ' is-dragging' : gesture.dragging === 'level' ? ' is-levelling' : gesture.dragging ? ' is-trimming' : ''}`}
            style={{ left: geometry.left, top, width: geometry.width, height }}
            data-shares={share?.of}
            onPointerDown={(event) => {
                pressedLevel.current = (event.target as Element).closest('.arrangement-clip__level') !== null;
                if (beside) event.stopPropagation(); else if (!marksTime(event)) gesture.onPointerDown(event);
            }}
            onPointerCancel={gesture.onPointerCancel}
            onClick={(event) => {
                if (beside) return enter(event);
                // A stretch that was marked on it stays marked.
                if (useEditingContextStore.getState().viewports.arrangement.selection.timeRange) return;
                onSelect(event as unknown as React.PointerEvent, 'release');
            }}
            onDoubleClick={(event) => {
                event.stopPropagation();
                if (beside) return;
                // On the line of a clip turned up or down: back to 0 dB.
                if (clip.gain === undefined || clip.locked || !pressedLevel.current) return enter(event);
                pointBack();
                useArrangementStore.getState().apply({ kind: 'setClipGain', clipId: clip.id!, gain: undefined });
            }}
            role="listitem"
            data-clip-id={clip.id}
            aria-label={`${trackName} — bars ${startBar} to ${endBar}, ${noteCount} notes${clip.mute ? ', muted' : ''}`}
        >
            {named && <span className="arrangement-clip__name">{faulted && <i className="arrangement-clip__fault" aria-hidden="true">⚠</i>}<span>{name}</span></span>}
            <ClipPicture clip={clip} source={source} width={geometry.width} height={height} part={partInSight(geometry, sight)} range={range} above={above} below={below} named={named} timebase={timebase} name={name ?? trackName} />
            <ClipSeams clip={clip} pxPerTick={pxPerTick} pulling={pulling} />
            {levelled && <span className="arrangement-clip__time" style={{ top: strip, height: (height - strip) * (1 - gainHeight(1)) }} onPointerMove={(event) => {
                const at = (gesture.tickUnderPointer(event, event.currentTarget.parentElement!) - clip.startTick) * pxPerTick;
                event.currentTarget.style.setProperty('--at', `${at}px`);
            }} />}
            {levelled && <Hint {...HINTS.clipGain} describe={false}><span className="arrangement-clip__level" onPointerMove={atHand} style={{ top: strip + (height - strip) * (1 - gainHeight(clip.gain)) }}><b>{gainLabel(clip.gain)}</b></span></Hint>}
            {!clip.locked && !beside && <><span className="arrangement-clip__edge is-left" style={{ width: zone }} /><span className="arrangement-clip__edge is-right" style={{ width: zone }} /></>}
        </button>
        {(shaped || levelled) && gesture.dragging !== 'move' && <ClipShapeView fades={shaped} levelled={levelled} clip={clip} left={geometry.left} width={geometry.width} height={height} y={top} top={strip} pxPerTick={pxPerTick} ppq={timebase.ppq || 960} bpm={timebase.tempoBpm || 120} selected={selected} name={name ?? trackName} />}
        {take && !beside && gesture.dragging !== 'move' && <Hint {...HINTS.clipTakes}>
            <button
                type="button" className="arrangement-clip-take" style={{ left: geometry.left + geometry.width, top: top + height }}
                aria-label={`Take ${take.at} of ${take.of}`} aria-expanded={takesOpen}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => { useTrackLaneViewStore.getState().showTakes(trackId, !takesOpen); if (event.detail > 0) event.currentTarget.blur(); }}
            >{take.at}/{take.of}</button>
        </Hint>}
        {clip.through && !beside && gesture.dragging !== 'move' && geometry.width >= EFFECTS_ROOM_PX && <ClipEffects clip={clip} left={geometry.left} bottom={top + height} width={geometry.width - (take ? TAKE_PX : 0)} />}
        {rolls && <ClipRoll clip={clip} left={geometry.left + geometry.width} y={top} height={height} until={until} pxPerTick={pxPerTick} selected={selected} name={name ?? trackName} onPull={setPulling} />}
        </>
    );
}
