import { useEffect, useMemo, useRef, useState } from 'react';
import type { ArrangementClip, Source } from '../../song/types';
import { clipPeaks } from '../../song/trackPeaks';
import type { PitchRange } from '../../store/trackLaneViewStore';
import { clipBarSpan, clipGeometry, NAMED_LANE } from './geometry';
import { paintClipCanvas } from './clipPaint';
import { WaveformCanvas } from '@openjammer/oj-ui';
import { useClipGesture } from './useClipGesture';
import { clipEdgeZone } from './pointerGestureLifetime';
import type { Timebase } from '../../song/time';
import { clipName } from '../../song/clipName';
import { ClipRoll } from './ClipRoll';
import { ClipSeams } from './ClipSeams';
import { ClipShapeView } from './ClipShapeView';

/** The roll at the end of a clip shows only where there is room to pull it out. */
const ROLL_ROOM_PX = 20;

export function ClipView({
    clip,
    source,
    trackName,
    range,
    pxPerTick,
    laneHeight,
    selected,
    faulted = false,
    takeCount = 1,
    onSelect,
    trackId,
    onEnter,
    beside = false,
    above,
    below,
    timebase,
    until,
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
    takeCount?: number;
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
    /** Where the next clip of the lane begins, in ticks: as far as this one can be pulled out. */
    until: number;
}) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const geometry = clipGeometry(clip.startTick, clip.lengthTick, 0, pxPerTick);
    const height = laneHeight - 8;
    const gesture = useClipGesture(clip, trackId, pxPerTick, geometry.width, height, onSelect);
    // A sound carries its own picture in the song.
    const { ppq, tempoBpm } = timebase;
    const peaks = useMemo(() => (source.kind === 'audio' ? clipPeaks(source, clip, 60 / tempoBpm / ppq) : null), [source, clip, ppq, tempoBpm]);
    const [pulling, setPulling] = useState(false);
    useEffect(() => {
        const canvas = canvasRef.current;
        if (canvas && source.kind === 'midi') paintClipCanvas(canvas, source, clip, geometry.width, height, range, { above, below });
    }, [source, clip, geometry.width, height, range, above, below]);
    const noteCount = source.kind === 'midi' ? source.notes.length : 0;
    const { startBar, endBar } = clipBarSpan(timebase, clip.startTick, clip.lengthTick);
    // A stopped plugin is said in the strip of the name.
    const name = clipName(clip, source, trackName) ?? (faulted ? trackName : undefined);
    const named = name !== undefined && geometry.width >= 36 && laneHeight >= NAMED_LANE;
    const zone = clipEdgeZone(geometry.width);
    const enter = (event: React.MouseEvent) => onEnter?.(clip.startTick + (event.clientX - event.currentTarget.getBoundingClientRect().left) / pxPerTick);
    // A clip of sound is played at its gain, through its fades: they are drawn and edited over it.
    const shaped = source.kind === 'audio';
    const rolls = !clip.locked && !beside && !gesture.dragging && (pulling || (until - clip.startTick - clip.lengthTick) * pxPerTick >= ROLL_ROOM_PX);
    return (
        <>
        <button
            type="button"
            className={`arrangement-clip${selected ? ' is-selected' : ''}${clip.mute ? ' is-muted' : ''}${clip.locked ? ' is-locked' : ''}${faulted ? ' is-faulted' : ''}${beside ? ' is-beside' : ''}${gesture.dragging === 'move' ? ' is-dragging' : gesture.dragging ? ' is-trimming' : ''}`}
            style={{ left: geometry.left, width: geometry.width, height }}
            onPointerDown={beside ? (event) => event.stopPropagation() : gesture.onPointerDown}
            onPointerCancel={gesture.onPointerCancel}
            onClick={(event) => { if (beside) enter(event); else onSelect(event as unknown as React.PointerEvent, 'release'); }}
            onDoubleClick={(event) => { event.stopPropagation(); if (!beside) enter(event); }}
            role="listitem"
            data-clip-id={clip.id}
            aria-label={`${trackName} — bars ${startBar} to ${endBar}, ${noteCount} notes${clip.mute ? ', muted' : ''}`}
        >
            {named && <span className="arrangement-clip__name">{faulted && <i className="arrangement-clip__fault" aria-hidden="true">⚠</i>}<span>{name}</span></span>}
            {takeCount > 1 && <span className="arrangement-clip__take" aria-label={`${takeCount} stacked takes`}>×{takeCount}</span>}
            {source.kind === 'midi' ? <canvas ref={canvasRef} className="arrangement-clip__canvas" role="img" aria-label={`midi content for ${name ?? trackName}`} /> : <WaveformCanvas peaks={peaks} width={geometry.width} height={Math.max(1, height - (named ? 18 : 0))} gain={clip.gain} className="arrangement-clip__waveform" label={`audio content for ${clip.name ?? source.name}`} />}
            <ClipSeams clip={clip} pxPerTick={pxPerTick} pulling={pulling} />
            {!clip.locked && !beside && <><span className="arrangement-clip__edge is-left" style={{ width: zone }} /><span className="arrangement-clip__edge is-right" style={{ width: zone }} /></>}
        </button>
        {shaped && gesture.dragging !== 'move' && <ClipShapeView clip={clip} left={geometry.left} width={geometry.width} height={height} top={named ? 18 : 0} pxPerTick={pxPerTick} ppq={timebase.ppq || 960} bpm={timebase.tempoBpm || 120} selected={selected} name={name ?? trackName} />}
        {rolls && <ClipRoll clip={clip} left={geometry.left + geometry.width} height={height} until={until} pxPerTick={pxPerTick} selected={selected} name={name ?? trackName} onPull={setPulling} />}
        </>
    );
}
