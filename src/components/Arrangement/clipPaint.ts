import { heardOf, roundsOf } from '../../song/rounds';
import { drawnAbove } from '../../song/strips';
import type { ArrangementClip, Source } from '../../song/types';
import type { PitchRange } from '../../store/trackLaneViewStore';
import { LEAST_NOTE, pitchRows, type Part } from './geometry';
import { placeOfGain } from './laneLevel';

/** How many pixels a bent note is drawn in at a time. */
const BENT_STEP = 2;

/**
 * Paints a clip's MIDI content into its body.
 *
 * The notes are `--text-secondary` rectangles at `0.55 + 0.45·vel/127` alpha
 * (spec 2.5), not the teal note colour: teal is reserved for AUDIO in this
 * language, and a clip that is already washed in its track's tint must not also
 * carry a second saturated hue. Velocity is the only thing modulating them, so
 * the shape of a part is legible at lane height without a single label.
 *
 * A note goes where it was bent, two semitones at the most, and quivers where
 * the mod strip was up.
 *
 * Only `part` of it is painted, for a clip that reaches far out of sight.
 */
let cachedSecondaryColor: string | null = null;
let colorCacheScheduled = false;

function resolveTextSecondary(canvas: HTMLCanvasElement): string {
    if (cachedSecondaryColor !== null) return cachedSecondaryColor;
    const value = getComputedStyle(canvas).getPropertyValue('--text-secondary');
    if (value) {
        cachedSecondaryColor = value;
        if (!colorCacheScheduled) {
            colorCacheScheduled = true;
            queueMicrotask(() => {
                cachedSecondaryColor = null;
                colorCacheScheduled = false;
            });
        }
    }
    return value;
}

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
    const targetW = Math.max(1, Math.ceil(part.width * ratio));
    const targetH = Math.max(1, Math.ceil(height * ratio));
    const resized = canvas.width !== targetW || canvas.height !== targetH;
    if (resized) {
        canvas.width = targetW;
        canvas.height = targetH;
    }
    const context = canvas.getContext('2d');
    if (!context) return;
    if (!resized) {
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.clearRect(0, 0, targetW, targetH);
    }
    context.setTransform(ratio, 0, 0, ratio, -part.left * ratio, 0);
    if (source.kind === 'midi') {
        const { top, row } = pitchRows(range, height, { above, below });
        const thick = Math.max(2, Math.min(4, row));
        const tickAt = (x: number) => clip.startTick + (x / width) * clip.lengthTick;
        const [fromTick, toTick] = [tickAt(part.left), tickAt(part.left + part.width)];
        const rounds = roundsOf(clip).filter((round) => round.to > fromTick && round.from < toTick);
        if (rounds.length === 0) return;
        // Fainter where the clip is turned down.
        const loud = Math.min(1, 0.2 + 0.8 * placeOfGain(clip.gain ?? 1) / placeOfGain(1));
        context.strokeStyle = context.fillStyle = resolveTextSecondary(canvas);
        context.lineWidth = thick;
        const hasStrips = Boolean(source.bend || source.wheel);
        const pxScale = width / clip.lengthTick;
        const singleUnlooped = !clip.round && rounds.length === 1 ? rounds[0]! : null;
        const singleShift = singleUnlooped ? singleUnlooped.origin - (clip.sourceStart ?? 0) : 0;
        const singleMinSrc = singleUnlooped ? Math.max(singleUnlooped.from, fromTick) - singleShift : 0;
        const singleMaxSrc = singleUnlooped ? Math.min(singleUnlooped.to, toTick) - singleShift : 0;
        let lastAlpha = -1;
        const notes = source.notes;
        for (let i = 0; i < notes.length; i++) {
            const note = notes[i]!;
            const y = top + (range.hi - note.pitch) * row + (row - thick) / 2;
            // Beside an open clip the lane shows only the pitches one looks at.
            if (y < top - thick || y > height) continue;
            if (singleUnlooped) {
                const noteEnd = note.tick + note.durTick;
                if (noteEnd < singleMinSrc || note.tick > singleMaxSrc) continue;
                const tick = note.tick + singleShift < singleUnlooped.from ? singleUnlooped.from : note.tick + singleShift;
                const endTick = noteEnd + singleShift > singleUnlooped.to ? singleUnlooped.to : noteEnd + singleShift;
                if (endTick <= tick || endTick < fromTick || tick > toTick) continue;
                const alpha = (0.55 + 0.45 * (note.vel ?? 96) / 127) * loud;
                if (alpha !== lastAlpha) {
                    context.globalAlpha = alpha;
                    lastAlpha = alpha;
                }
                const left = (tick - clip.startTick) * pxScale;
                const wide = Math.max(LEAST_NOTE, (endTick - tick) * pxScale);
                if (!hasStrips) {
                    context.fillRect(left, y, wide, thick);
                    continue;
                }
                const up = (x: number) => drawnAbove(source, tickAt(x) - singleShift, x);
                const first = Math.max(left, part.left - BENT_STEP);
                const last = Math.min(left + wide, part.left + part.width + BENT_STEP);
                context.beginPath();
                context.moveTo(first, y + thick / 2 - up(first) * row);
                for (let x = first + BENT_STEP; x < last; x += BENT_STEP) context.lineTo(x, y + thick / 2 - up(x) * row);
                context.lineTo(last, y + thick / 2 - up(last) * row);
                context.stroke();
                continue;
            }
            const occurrences = heardOf(note, clip, rounds);
            if (occurrences.length === 0) continue;
            const alpha = (0.55 + 0.45 * (note.vel ?? 96) / 127) * loud;
            if (alpha !== lastAlpha) {
                context.globalAlpha = alpha;
                lastAlpha = alpha;
            }
            for (let j = 0; j < occurrences.length; j++) {
                const { tick, endTick, shift } = occurrences[j]!;
                if (endTick < fromTick || tick > toTick) continue;
                const left = (tick - clip.startTick) * pxScale;
                const wide = Math.max(LEAST_NOTE, (endTick - tick) * pxScale);
                if (!hasStrips) {
                    context.fillRect(left, y, wide, thick);
                    continue;
                }
                /** How far above its key the note is heard, in rows. */
                const up = (x: number) => drawnAbove(source, tickAt(x) - shift, x);
                const first = Math.max(left, part.left - BENT_STEP);
                const last = Math.min(left + wide, part.left + part.width + BENT_STEP);
                context.beginPath();
                context.moveTo(first, y + thick / 2 - up(first) * row);
                for (let x = first + BENT_STEP; x < last; x += BENT_STEP) context.lineTo(x, y + thick / 2 - up(x) * row);
                context.lineTo(last, y + thick / 2 - up(last) * row);
                context.stroke();
            }
        }
        context.globalAlpha = 1;
        return;
    }
}
