import { heardOf, roundsOf } from '../../song/rounds';
import type { ArrangementClip, Source } from '../../song/types';
import type { PitchRange } from '../../store/trackLaneViewStore';
import { LEAST_NOTE, pitchRows, type Part } from './geometry';
import { placeOfGain } from './laneLevel';

/**
 * Paints a clip's MIDI content into its body.
 *
 * The notes are `--text-secondary` rectangles at `0.55 + 0.45·vel/127` alpha
 * (spec 2.5), not the teal note colour: teal is reserved for AUDIO in this
 * language, and a clip that is already washed in its track's tint must not also
 * carry a second saturated hue. Velocity is the only thing modulating them, so
 * the shape of a part is legible at lane height without a single label.
 *
 * Only `part` of it is painted, for a clip that reaches far out of sight.
 */
export function paintClipCanvas(
    canvas: HTMLCanvasElement,
    source: Source,
    clip: ArrangementClip,
    width: number,
    height: number,
    range: PitchRange,
    { above = 4, below, part = { left: 0, width } }: { above?: number; below?: number; part?: Part } = {},
) {
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.ceil(part.width * ratio));
    canvas.height = Math.max(1, Math.ceil(height * ratio));
    const context = canvas.getContext('2d');
    if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, -part.left * ratio, 0);
    const styles = getComputedStyle(canvas);
    if (source.kind === 'midi') {
        const { top, row } = pitchRows(range, height, { above, below });
        const thick = Math.max(2, Math.min(4, row));
        const tickAt = (x: number) => clip.startTick + (x / width) * clip.lengthTick;
        const [fromTick, toTick] = [tickAt(part.left), tickAt(part.left + part.width)];
        const rounds = roundsOf(clip).filter((round) => round.to > fromTick && round.from < toTick);
        // Fainter where the clip is turned down.
        const loud = Math.min(1, 0.2 + 0.8 * placeOfGain(clip.gain ?? 1) / placeOfGain(1));
        context.fillStyle = styles.getPropertyValue('--text-secondary');
        for (const note of source.notes) {
            const y = top + (range.hi - note.pitch) * row + (row - thick) / 2;
            // Beside an open clip the lane shows only the pitches one looks at.
            if (y < top - thick || y > height) continue;
            context.globalAlpha = (0.55 + 0.45 * (note.vel ?? 96) / 127) * loud;
            for (const { tick, endTick } of heardOf(note, clip, rounds)) {
                if (endTick < fromTick || tick > toTick) continue;
                context.fillRect((tick - clip.startTick) / clip.lengthTick * width, y, Math.max(LEAST_NOTE, (endTick - tick) / clip.lengthTick * width), thick);
            }
        }
        context.globalAlpha = 1;
        return;
    }
}
