import { useEffect, useMemo, useRef } from 'react';
import { WaveformCanvas } from '@openjammer/oj-ui';
import { swellAt } from '../../song/envelope';
import { clipPeaks } from '../../song/trackPeaks';
import type { Timebase } from '../../song/time';
import type { ArrangementClip, Source } from '../../song/types';
import { initialPitchRange, type PitchRange } from '../../store/trackLaneViewStore';
import { paintClipCanvas } from './clipPaint';
import { CLIP_NAME_HEIGHT, type Part } from './geometry';

/** The pitches a part uses. */
function pitchesOf(source: Source): PitchRange {
    const pitches = source.kind === 'midi' ? source.notes.map(({ pitch }) => pitch) : [];
    return initialPitchRange(pitches.reduce((lo, pitch) => Math.min(lo, pitch), Infinity), pitches.reduce((hi, pitch) => Math.max(hi, pitch), -Infinity));
}

/** What a clip holds, its notes or its wave: in its lane, and in the hand that moves it. */
export function ClipPicture({ clip, source, width, height, part, range, above, below, named, timebase: { ppq, tempoBpm, tempos }, name }: {
    clip: ArrangementClip;
    source: Source;
    width: number;
    height: number;
    /** What of it is painted. */
    part: Part;
    /** The pitches its lane shows; without one, its own. */
    range?: PitchRange;
    /** What stands above and below the notes. */
    above: number;
    below?: number;
    /** A wave leaves room for the clip's name. */
    named: boolean;
    timebase: Timebase;
    name: string;
}) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    // A sound carries its own picture in the song.
    const peaks = useMemo(() => (source.kind === 'audio' ? clipPeaks(source, clip, { tempoBpm, tempos, ppq }) : null), [source, clip, ppq, tempoBpm, tempos]);
    const { gain, envelope, lengthTick } = clip;
    const loud = useMemo(() => (envelope ? (at: number) => (gain ?? 1) * swellAt(envelope, at * lengthTick) : gain), [gain, envelope, lengthTick]);
    const own = useMemo(() => pitchesOf(source), [source]);
    const pitches = range ?? own;
    const { left, width: wide } = part;
    useEffect(() => {
        if (canvasRef.current) paintClipCanvas(canvasRef.current, source, clip, width, height, pitches, { above, below, part: { left, width: wide } });
    }, [source, clip, width, height, pitches, above, below, left, wide]);
    if (source.kind === 'midi') return <canvas ref={canvasRef} className="arrangement-clip__canvas" style={{ left, width: wide }} role="img" aria-label={`midi content for ${name}`} />;
    return <WaveformCanvas peaks={peaks} width={width} height={Math.max(1, height - (named ? CLIP_NAME_HEIGHT : 0))} part={part} gain={loud} className="arrangement-clip__waveform" label={`audio content for ${name}`} />;
}
