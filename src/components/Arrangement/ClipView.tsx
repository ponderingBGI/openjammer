import { useEffect, useMemo, useRef } from 'react';
import type { ArrangementClip, Source } from '../../song/types';
import { hexPeaksWindow } from '../../utils/audioMetadata';
import type { PitchRange } from '../../store/trackLaneViewStore';
import { clipBarSpan, clipGeometry } from './geometry';
import { paintClipCanvas } from './clipPaint';
import { WaveformCanvas } from '@openjammer/oj-ui';
import { useClipGesture } from './useClipGesture';
import { clipEdgeZone } from './dragController';
import type { Timebase } from '../../song/time';
import { ClipShapeView } from './ClipShapeView';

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
    onDoubleClick,
    timebase,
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
    onDoubleClick?: () => void;
    timebase: Timebase;
}) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const geometry = clipGeometry(clip.startTick, clip.lengthTick, 0, pxPerTick);
    const height = laneHeight - 8;
    const gesture = useClipGesture(clip, trackId, pxPerTick, geometry.width, height, onSelect);
    // A sound carries its own picture in the song.
    const peaks = useMemo(() => {
        if (source.kind !== 'audio' || !source.peaks) return null;
        const seconds = (clip.lengthTick / (timebase.ppq || 960)) * (60 / (timebase.tempoBpm || 120));
        return hexPeaksWindow(source.peaks, source.frames, clip.sourceStart ?? 0, seconds * source.sampleRate);
    }, [source, clip.lengthTick, clip.sourceStart, timebase.ppq, timebase.tempoBpm]);
    useEffect(() => {
        const canvas = canvasRef.current;
        if (canvas && source.kind === 'midi') paintClipCanvas(canvas, source, clip, geometry.width, height, range);
    }, [source, clip, geometry.width, height, range]);
    const noteCount = source.kind === 'midi' ? source.notes.length : 0;
    const { startBar, endBar } = clipBarSpan(timebase, clip.startTick, clip.lengthTick);
    const named = geometry.width >= 36 && laneHeight >= 30;
    const zone = clipEdgeZone(geometry.width);
    // A clip of sound is played at its gain, through its fades: they are drawn and edited over it.
    const shaped = source.kind === 'audio';
    return (
        <>
        <button
            type="button"
            className={`arrangement-clip${selected ? ' is-selected' : ''}${clip.mute ? ' is-muted' : ''}${clip.locked ? ' is-locked' : ''}${faulted ? ' is-faulted' : ''}${gesture.dragging === 'move' ? ' is-dragging' : gesture.dragging ? ' is-trimming' : ''}`}
            style={{ left: geometry.left, width: geometry.width, height }}
            onPointerDown={gesture.onPointerDown}
            onPointerCancel={gesture.onPointerCancel}
            onClick={(event) => onSelect(event as unknown as React.PointerEvent, 'release')}
            onDoubleClick={(event) => { event.stopPropagation(); onDoubleClick?.(); }}
            role="listitem"
            data-clip-id={clip.id}
            aria-label={`${trackName} — bars ${startBar} to ${endBar}, ${noteCount} notes${clip.mute ? ', muted' : ''}`}
        >
            {named && <span className="arrangement-clip__name">{faulted && <i className="arrangement-clip__fault" aria-hidden="true">⚠</i>}<span>{clip.name ?? source.name}</span></span>}
            {takeCount > 1 && <span className="arrangement-clip__take" aria-label={`${takeCount} stacked takes`}>×{takeCount}</span>}
            {source.kind === 'midi' ? <canvas ref={canvasRef} className="arrangement-clip__canvas" role="img" aria-label={`midi content for ${clip.name ?? source.name}`} /> : <WaveformCanvas peaks={peaks} width={geometry.width} height={Math.max(1, height - (named ? 18 : 0))} gain={clip.gain} className="arrangement-clip__waveform" label={`audio content for ${clip.name ?? source.name}`} />}
            {!clip.locked && <><span className="arrangement-clip__edge is-left" style={{ width: zone }} /><span className="arrangement-clip__edge is-right" style={{ width: zone }} /></>}
        </button>
        {shaped && gesture.dragging !== 'move' && <ClipShapeView clip={clip} left={geometry.left} width={geometry.width} height={height} top={named ? 18 : 0} pxPerTick={pxPerTick} ppq={timebase.ppq || 960} bpm={timebase.tempoBpm || 120} selected={selected} name={clip.name ?? source.name} />}
        </>
    );
}
