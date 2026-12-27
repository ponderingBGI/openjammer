import { memo, useRef, useState } from 'react';
import { Hint, IconFolder } from '@openjammer/oj-ui';
import { parseBlobRef } from '../../core/coreLive';
import { useCoreLive } from '../../core/coreLiveStore';
import { HINTS } from '../../hints';
import type { ArrangementClip, Source } from '../../song/types';
import { useCoreRelink } from '../Dialogs/coreRelinkStore';
import { useTrackLaneViewStore, type PitchRange } from '../../store/trackLaneViewStore';
import { clipBarSpan, clipStands, partInSight, type Part, type Share } from './geometry';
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
import { gainHeight } from './clipShape';
import { LevelCurve, LevelLine } from './LevelLine';
import { pullPoint } from './levelPoint';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';

/** The roll at the end of a clip shows only where there is room to pull it out. */
const ROLL_ROOM_PX = 20;
/** The least a clip is for the names of its effects, and what they leave of it to the badge of its takes. */
const EFFECTS_ROOM_PX = 56;
const TAKE_PX = 52;

interface ClipViewProps {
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
}

function sameClipViewProps(prev: ClipViewProps, next: ClipViewProps): boolean {
    return (
        prev.clip === next.clip &&
        prev.source === next.source &&
        prev.trackName === next.trackName &&
        prev.range.lo === next.range.lo &&
        prev.range.hi === next.range.hi &&
        prev.pxPerTick === next.pxPerTick &&
        prev.laneHeight === next.laneHeight &&
        prev.selected === next.selected &&
        prev.faulted === next.faulted &&
        prev.trackId === next.trackId &&
        prev.beside === next.beside &&
        prev.above === next.above &&
        prev.below === next.below &&
        prev.timebase === next.timebase &&
        prev.sight.left === next.sight.left &&
        prev.sight.width === next.sight.width &&
        prev.until === next.until &&
        prev.take?.at === next.take?.at &&
        prev.take?.of === next.take?.of &&
        prev.share?.row === next.share?.row &&
        prev.share?.of === next.share?.of &&
        Boolean(prev.onEnter) === Boolean(next.onEnter)
    );
}

export const ClipView = memo(function ClipView({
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
}: ClipViewProps) {
    const [pulling, setPulling] = useState(false);
    const takesOpen = useTrackLaneViewStore((state) => state.takesByTrack[trackId] === true);
    const noteCount = source.kind === 'midi' ? source.notes.length : 0;
    const { startBar, endBar } = clipBarSpan(timebase, clip.startTick, clip.lengthTick);
    // A stopped plugin is said in the strip of the name.
    const name = clipName(clip, source, trackName) ?? (faulted ? trackName : undefined);
    const { top, height, strip, ...geometry } = clipStands(clip, name, laneHeight, pxPerTick, share);
    const named = strip > 0;
    const zone = clipEdgeZone(geometry.width);
    const gesture = useClipGesture(clip, trackId, pxPerTick, geometry.width, height, onSelect, height - strip);
    const levelled = !beside && geometry.levelled;
    // Asked at the press: the clip holds the pointer after it, so a click is the clip's own wherever it was.
    const pressedLevel = useRef(false);
    /** The point of its line that the hand has. */
    const [heldPoint, setHeldPoint] = useState<number | null>(null);
    const bends = (event: React.PointerEvent) => pressedLevel.current && event.altKey && !event.shiftKey && !event.ctrlKey && !event.metaKey && useEditingContextStore.getState().viewports.arrangement.tool === 'select';
    /** The hand that marks a stretch of time is the surface's: it goes on over other lanes. With Ctrl or Alt a press is for the clip wherever it is. */
    const marksTime = (event: React.PointerEvent) => {
        const { tool, selection } = useEditingContextStore.getState().viewports.arrangement;
        return tool === 'select' && !event.ctrlKey && !event.metaKey && !event.altKey && (!event.shiftKey || selection.timeRange !== null) && (event.target as Element).closest('.arrangement-clip__time') !== null;
    };
    const enter = (event: React.MouseEvent) => onEnter?.(clip.startTick + (event.clientX - event.currentTarget.getBoundingClientRect().left) / pxPerTick);
    // A clip of sound is played through its fades: they are drawn and edited over it.
    const shaped = source.kind === 'audio';
    // The project does not hold its file: it is silent, and says so where it lies.
    const lost = useCoreLive((state) => shaped && state.missing.size > 0 && state.missing.has(parseBlobRef(source.blob ?? '')?.hash ?? ''));
    const rolls = !clip.locked && !beside && !gesture.dragging && (pulling || (until - clip.startTick - clip.lengthTick) * pxPerTick >= ROLL_ROOM_PX);
    return (
        <>
        <button
            type="button"
            className={`arrangement-clip${selected ? ' is-selected' : ''}${clip.mute ? ' is-muted' : ''}${clip.locked ? ' is-locked' : ''}${faulted ? ' is-faulted' : ''}${lost ? ' is-lost' : ''}${beside ? ' is-beside' : ''}${gesture.dragging === 'move' ? ' is-dragging' : gesture.dragging === 'level' ? ' is-levelling' : gesture.dragging ? ' is-trimming' : ''}`}
            style={{ left: geometry.left, top, width: geometry.width, height }}
            data-shares={share?.of}
            onPointerDown={(event) => {
                pressedLevel.current = (event.target as Element).closest('.arrangement-clip__level') !== null;
                if (beside) event.stopPropagation();
                else if (bends(event)) {
                    const tick = gesture.tickUnderPointer({ clientX: event.clientX, ctrlKey: false, metaKey: false }, event.currentTarget) - clip.startTick;
                    pullPoint(event, clip, { added: Math.max(0, Math.min(clip.lengthTick, tick)) }, height - strip, pxPerTick, setHeldPoint);
                } else if (!marksTime(event)) gesture.onPointerDown(event);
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
            {levelled && clip.envelope && <LevelCurve clip={clip} top={strip} height={height - strip} pxPerTick={pxPerTick} />}
            {levelled && !clip.envelope && <LevelLine gain={clip.gain} style={{ top: strip + (height - strip) * (1 - gainHeight(clip.gain)) }} />}
            {!clip.locked && !beside && <><span className="arrangement-clip__edge is-left" style={{ width: zone }} /><span className="arrangement-clip__edge is-right" style={{ width: zone }} /></>}
        </button>
        {(shaped || levelled) && gesture.dragging !== 'move' && <ClipShapeView fades={shaped} levelled={levelled} clip={clip} left={geometry.left} width={geometry.width} height={height} y={top} top={strip} pxPerTick={pxPerTick} ppq={timebase.ppq || 960} bpm={timebase.tempoBpm || 120} selected={selected} name={name ?? trackName} heldPoint={heldPoint} onHoldPoint={setHeldPoint} />}
        {take && !beside && gesture.dragging !== 'move' && <Hint {...HINTS.clipTakes}>
            <button
                type="button" className="arrangement-clip-take" style={{ left: geometry.left + geometry.width, top: top + height }}
                aria-label={`Take ${take.at} of ${take.of}`} aria-expanded={takesOpen}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => { useTrackLaneViewStore.getState().showTakes(trackId, !takesOpen); if (event.detail > 0) event.currentTarget.blur(); }}
            >{take.at}/{take.of}</button>
        </Hint>}
        {lost && !beside && gesture.dragging !== 'move' && <Hint {...HINTS.soundMissing}>
            <button
                type="button" className="arrangement-clip-find" style={{ left: geometry.left + geometry.width / 2, top: top + (strip + height) / 2 }}
                aria-label={`Find ${name ?? trackName}`}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() => useCoreRelink.getState().show()}
            ><IconFolder size={14} /></button>
        </Hint>}
        {clip.through && !beside && gesture.dragging !== 'move' && geometry.width >= EFFECTS_ROOM_PX && <ClipEffects clip={clip} left={geometry.left} bottom={top + height} width={geometry.width - (take ? TAKE_PX : 0)} />}
        {rolls && <ClipRoll clip={clip} left={geometry.left + geometry.width} y={top} height={height} until={until} pxPerTick={pxPerTick} selected={selected} name={name ?? trackName} onPull={setPulling} />}
        </>
    );
}, sameClipViewProps);
