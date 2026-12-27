import { memo, useEffect, useMemo, useRef } from 'react';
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
    if (source.kind !== 'midi') return initialPitchRange(Infinity, -Infinity);
    let lo = Infinity;
    let hi = -Infinity;
    const notes = source.notes;
    for (let i = 0; i < notes.length; i++) {
        const pitch = notes[i]!.pitch;
        if (pitch < lo) lo = pitch;
        if (pitch > hi) hi = pitch;
    }
    return initialPitchRange(lo, hi);
}

/** What a clip holds, its notes or its wave: in its lane, and in the hand that moves it. */
export const ClipPicture = memo(function ClipPicture({ clip, source, width, height, part, range, above, below, named, timebase: { ppq, tempoBpm, tempos }, name }: {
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
    const { gain, envelope, lengthTick, sourceStart, round, into } = clip;
    const loud = useMemo(() => (envelope ? (at: number) => (gain ?? 1) * swellAt(envelope, at * lengthTick) : gain), [gain, envelope, lengthTick]);
    const own = useMemo(() => (range ? undefined : pitchesOf(source)), [range, source]);
    const pitches = range ?? own!;
    const pitchLo = pitches.lo;
    const pitchHi = pitches.hi;
    const { left, width: wide } = part;
    useEffect(() => {
        if (canvasRef.current) paintClipCanvas(canvasRef.current, source, clip, width, height, { lo: pitchLo, hi: pitchHi }, { above, below, part: { left, width: wide } });
        // eslint-disable-next-line react-hooks/exhaustive-deps -- clip.startTick only translates the clip element; MIDI canvas pixels depend only on lengthTick/sourceStart/round/into/gain and part window
    }, [source, lengthTick, sourceStart, round, into, gain, width, height, pitchLo, pitchHi, above, below, left, wide]);
    if (source.kind === 'midi') return <canvas ref={canvasRef} className="arrangement-clip__canvas" style={{ left, width: wide }} role="img" aria-label={`midi content for ${name}`} />;
    return <WaveformCanvas peaks={peaks} width={width} height={Math.max(1, height - (named ? CLIP_NAME_HEIGHT : 0))} part={part} gain={loud} className="arrangement-clip__waveform" label={`audio content for ${name}`} />;
});
