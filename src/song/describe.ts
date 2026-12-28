// src/song/describe.ts — render an Arrangement as a compact, readable summary an
// AGENT (and a human) reads to GROUND itself before editing (agents.md: "Ground every
// plan in what is already on the canvas before you add anything"). It is the read half
// of the agent's timeline surface — the reversible verbs are the write half — and it
// names entities by their stable id + musical bar.beat (never raw ticks), so the
// summary the agent reads and the verbs it emits speak the same coordinates. Pure.

import { noteLabel } from '../components/controls/noteNames';
import { arrangementLengthTicks, barOf, barToTick, formatBarBeat, timebase, type Timebase } from './time';
import { heardOf, roundsOf } from './rounds';
import type { Arrangement, ArrangementClip, ArrangementNote, ArrangementTrack } from './types';
import { addressableTrackParams } from './automation';

function clipNotes(arr: Arrangement, sourceId: string): ArrangementNote[] {
    const source = arr.sources?.[sourceId];
    return source?.kind === 'midi' ? source.notes : [];
}

/** Keep the grounding summary bounded even for generated/dense MIDI clips. */
export const DESCRIBE_NOTE_CAP = 24;
/** Default tracks per page in compact summary mode. */
export const DESCRIBE_SUMMARY_PAGE_SIZE = 40;
/** Default tracks per page when paginating detailed track descriptions. */
export const DESCRIBE_DETAIL_PAGE_SIZE = 16;

export interface DescribeOptions {
    /** Filter to specific tracks by id, ref, or name (case-insensitive fallback). */
    tracks?: readonly string[];
    /** 1-based inclusive bar bounds for filtering clips. */
    fromBar?: number;
    toBar?: number;
    /** Compact outline: one summary line per track (no per-clip/per-note dump). */
    summary?: boolean;
    /** 1-based page number over matching tracks. */
    page?: number;
    /** Tracks per page (defaults to 40 in summary mode, 16 in detailed paged mode). */
    pageSize?: number;
}

/** Whether an arrangement is large enough that unbounded `read_song` would blow agent context. */
export function isLargeArrangement(arr: Arrangement): boolean {
    if (arr.tracks.length > 32) return true;
    let clips = 0;
    for (const t of arr.tracks) {
        clips += t.clips.length;
        if (clips > 128) return true;
    }
    return false;
}

interface ClipScan {
    clip: ArrangementClip;
    count: number;
    sample: ArrangementNote[];
}

interface TrackScan {
    ext: { lo: number; hi: number; first: number; last: number; count: number } | null;
    clips: ClipScan[];
}

/** Single-pass scan over a track's clips: computes pitch/tick extent, visible note counts, and capped note samples without redundant roundsOf/heardOf allocations. */
function scanTrack(
    arr: Arrangement,
    track: ArrangementTrack,
    collectSamples: boolean,
    fromTick: number,
    toTick: number,
): TrackScan {
    let lo = Infinity;
    let hi = -Infinity;
    let first = Infinity;
    let last = 0;
    let totalCount = 0;
    const scannedClips: ClipScan[] = [];
    const bounded = fromTick > 0 || toTick < Infinity;

    for (const clip of track.clips) {
        const clipEnd = clip.startTick + clip.lengthTick;
        if (bounded && (clip.startTick >= toTick || clipEnd <= fromTick)) continue;
        const notes = clipNotes(arr, clip.sourceId);
        let clipCount = 0;
        const sample: ArrangementNote[] = [];

        if (notes.length > 0) {
            if (clip.round === undefined) {
                // Fast unlooped path: zero allocations per note.
                const shift = clip.startTick - (clip.sourceStart ?? 0);
                for (let i = 0; i < notes.length; i++) {
                    const n = notes[i]!;
                    const start = n.tick + shift;
                    const end = start + n.durTick;
                    const visStart = start > clip.startTick ? start : clip.startTick;
                    const visEnd = end < clipEnd ? end : clipEnd;
                    if (visEnd <= visStart) continue;
                    clipCount++;
                    totalCount++;
                    if (n.pitch < lo) lo = n.pitch;
                    if (n.pitch > hi) hi = n.pitch;
                    if (visStart < first) first = visStart;
                    if (visEnd > last) last = visEnd;
                    if (collectSamples && sample.length < DESCRIBE_NOTE_CAP) sample.push(n);
                }
            } else {
                // Looped clip: compute rounds once per clip.
                const rounds = roundsOf(clip);
                for (let i = 0; i < notes.length; i++) {
                    const n = notes[i]!;
                    const heard = heardOf(n, clip, rounds);
                    if (!heard.length) continue;
                    clipCount++;
                    totalCount++;
                    if (n.pitch < lo) lo = n.pitch;
                    if (n.pitch > hi) hi = n.pitch;
                    const hFirst = heard[0]!.tick;
                    const hLast = heard[heard.length - 1]!.endTick;
                    if (hFirst < first) first = hFirst;
                    if (hLast > last) last = hLast;
                    if (collectSamples && sample.length < DESCRIBE_NOTE_CAP) sample.push(n);
                }
            }
        }
        scannedClips.push({ clip, count: clipCount, sample });
    }

    return {
        ext: totalCount === 0 ? null : { lo, hi, first, last, count: totalCount },
        clips: scannedClips,
    };
}

function describeClipNotes(sample: readonly ArrangementNote[], total: number): string {
    if (total === 0) return '';
    const shown = sample.map((note) =>
        `{id ${note.id ?? '(unassigned)'}, pitch ${note.pitch}, tick ${note.tick}, durTick ${note.durTick}, vel ${note.vel ?? 64}}`,
    );
    const omitted = total - shown.length;
    return `\n        notes (first ${shown.length} of ${total}): ${shown.join('; ')}${omitted > 0 ? `; +${omitted} more` : ''}`;
}

function describeTrack(
    arr: Arrangement,
    tb: Timebase,
    track: ArrangementTrack,
    index: number,
    summary: boolean,
    fromTick: number,
    toTick: number,
): string {
    const head = `  ${index + 1}. "${track.name ?? track.ref}" (id ${track.id}, ref ${track.ref}, gain ${(track.gainDb ?? 0).toFixed(1)} dB, pan ${(track.pan ?? 0).toFixed(2)})${track.mute ? ' — MUTED' : ''}${track.solo ? ' — SOLO' : ''}`;
    const what = track.aside ? ' (a finished song to compare with, no part of this one)' : track.shared ? ' (an effect the other tracks share)' : '';
    const { ext, clips: scannedClips } = scanTrack(arr, track, !summary, fromTick, toTick);
    const clipCount = scannedClips.length;
    const clipWord = clipCount === 1 ? 'clip' : 'clips';
    const body = ext
        ? `${clipCount} ${clipWord}, ${ext.count} notes, ` +
          `${noteLabel(ext.lo)}–${noteLabel(ext.hi)}, ` +
          `bars ${formatBarBeat(tb, ext.first)}–${formatBarBeat(tb, ext.last)}`
        : `${clipCount} ${clipWord}, empty`;

    if (summary) {
        const autoCount = track.automation?.length ?? 0;
        const autoNote = autoCount ? `, ${autoCount} automation ${autoCount === 1 ? 'lane' : 'lanes'}` : '';
        return `${head}${what}: ${body}${autoNote}`;
    }

    const clips = scannedClips
        .map(({ clip: c, count, sample }) => {
            const line = c.envelope?.length ? ` times ${c.envelope.map(({ tick, gain }) => `${tick}:${Number(gain.toFixed(3))}`).join(' ')}` : '';
            const gain = c.gain === undefined && !line ? '' : `, gain ${c.gain ?? 1}${line}`;
            const fades = c.fadeIn || c.fadeOut ? `, fades ${c.fadeIn?.lengthTick ?? 0}/${c.fadeOut?.lengthTick ?? 0}` : '';
            return `      • clip ${c.id} at ${formatBarBeat(tb, c.startTick)}, length ${c.lengthTick}${c.round ? `, repeats every ${c.round}` : ''}, source ${c.sourceId} (${count} notes${gain}${fades})${describeClipNotes(sample, count)}`;
        })
        .join('\n');
    const lanes = track.automation ?? [];
    const automation = lanes.length
        ? (() => {
              const addressable = addressableTrackParams(arr, track);
              return lanes
                  .map((l) => {
                      const param = addressable.find((item) => item.ref === l.ref && item.id === l.param);
                      return `      ~ automation ${l.id}: ${param ? `${param.label.group} · ${param.label.name}` : `${l.ref} param ${l.param}`} [${l.state ?? 'Play'}] (${l.points.length} points)`;
                  })
                  .join('\n');
          })()
        : '';
    return [head + what, `      ${body}`, clips, automation].filter((s) => s.length > 0).join('\n');
}

function matchesTrackFilter(track: ArrangementTrack, filters: ReadonlySet<string>, lowerFilters: ReadonlySet<string>): boolean {
    if (track.id && (filters.has(track.id) || lowerFilters.has(track.id.toLowerCase()))) return true;
    if (filters.has(track.ref) || lowerFilters.has(track.ref.toLowerCase())) return true;
    if (track.name && (filters.has(track.name) || lowerFilters.has(track.name.toLowerCase()))) return true;
    return false;
}

/**
 * A multi-line summary: title + tempo/meter/length, sections at bar.beat, then each
 * track with its ids, note count, pitch range, bar span, clips, and automation. The
 * ids are exactly the ones the reversible verbs target, so an agent can read this and
 * immediately author against it. Supports optional filtering, pagination, and compact
 * summary mode for huge arrangements (e.g. 1,000 tracks).
 */
export function describeArrangement(arr: Arrangement, opts: DescribeOptions = {}): string {
    const tb = timebase(arr);
    const [bpb, unit] = arr.timeSignature ?? [4, 4];
    const bars = barOf(tb, arrangementLengthTicks(arr)) - 1;
    const lines: string[] = [];
    lines.push(`"${arr.name}" — ${arr.tempoBpm} BPM, ${bpb}/${unit}, ${bars} bars (ppq ${tb.ppq}, ticksPerBar ${tb.ticksPerBar})`);
    for (const { tick, bpm, glide } of arr.tempos?.slice(1) ?? []) lines.push(`  ${bpm} BPM from ${formatBarBeat(tb, tick)}${glide ? ', gliding to the next' : ''}`);

    for (const { bar, beatsPerBar, unit: beat } of tb.meters.slice(1)) lines.push(`  ${beatsPerBar}/${beat} from bar ${bar}`);

    const sections = (arr.locations ?? []).filter((location) => location.kind === 'section');
    if (sections.length > 0) {
        lines.push(
            'Sections: ' +
                sections.map((s) => `${s.name} (${formatBarBeat(tb, s.startTick)})`).join(', '),
        );
    }
    const otherLocations = (arr.locations ?? []).filter((location) => location.kind !== 'section');
    if (otherLocations.length > 0) lines.push('Locations: ' + otherLocations.map((location) => `${location.kind} ${location.name} (${formatBarBeat(tb, location.startTick)}${location.endTick === undefined ? '' : `–${formatBarBeat(tb, location.endTick)}`})`).join(', '));

    const fromTick = opts.fromBar !== undefined ? barToTick(tb, Math.max(1, Math.floor(opts.fromBar))) : 0;
    const toTick = opts.toBar !== undefined ? barToTick(tb, Math.max(1, Math.floor(opts.toBar)) + 1) : Infinity;
    const summary = opts.summary === true;

    let matching: Array<{ track: ArrangementTrack; origIndex: number }> = arr.tracks.map((track, origIndex) => ({ track, origIndex }));
    if (opts.tracks?.length) {
        const filters = new Set(opts.tracks.map((s) => s.trim()).filter(Boolean));
        const lowerFilters = new Set([...filters].map((s) => s.toLowerCase()));
        matching = matching.filter(({ track }) => matchesTrackFilter(track, filters, lowerFilters));
    }

    if (arr.tracks.length === 0) {
        lines.push('No tracks yet — an empty page.');
    } else if (matching.length === 0) {
        lines.push(`No tracks matched filter (${opts.tracks?.join(', ')}). Song has ${arr.tracks.length} tracks.`);
    } else {
        const usePaging = summary || opts.page !== undefined || opts.pageSize !== undefined;
        if (usePaging) {
            const pageSize = Math.max(1, opts.pageSize ?? (summary ? DESCRIBE_SUMMARY_PAGE_SIZE : DESCRIBE_DETAIL_PAGE_SIZE));
            const totalPages = Math.max(1, Math.ceil(matching.length / pageSize));
            const page = Math.max(1, Math.min(Math.floor(opts.page ?? 1), totalPages));
            const start = (page - 1) * pageSize;
            const slice = matching.slice(start, start + pageSize);
            const rangeNote = opts.fromBar !== undefined || opts.toBar !== undefined ? `, bars ${opts.fromBar ?? 1}–${opts.toBar ?? bars}` : '';
            lines.push(`Tracks (${start + 1}–${start + slice.length} of ${matching.length}, page ${page}/${totalPages}${summary ? ', summary' : ''}${rangeNote}):`);
            for (const { track, origIndex } of slice) {
                lines.push(describeTrack(arr, tb, track, origIndex, summary, fromTick, toTick));
            }
            const hints: string[] = [];
            if (page < totalPages) hints.push(`next page: read_song with page=${page + 1}${summary ? ', summary=true' : ''}`);
            if (summary) hints.push('for clip/note ids: read_song with tracks="<id or name>" (and optional from/to bars)');
            if (hints.length) lines.push(`(${hints.join('; ')})`);
        } else {
            lines.push('Tracks:');
            for (const { track, origIndex } of matching) {
                lines.push(describeTrack(arr, tb, track, origIndex, false, fromTick, toTick));
            }
        }
    }

    return lines.join('\n');
}
