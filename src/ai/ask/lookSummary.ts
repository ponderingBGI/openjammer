/**
 * Scalable inspection views for `look patch` and `look song` on huge patches
 * and 1,000-track timelines: structured summaries, pagination, track/bar
 * filtering, and node/wire search so an agent never hits blind 24 KB truncation.
 */

import { backstage, throughCables } from '../../core/backstage';
import { isGroupKind, PANEL_IN, PANEL_OUT } from '../../core/coreGroups';
import type { CoreInside } from '../../core/CoreSession';
import { givenName, type CoreModel } from '../../core/projection';
import { splitRef } from '../../core/protocol';
import { sendsOf } from '../../core/sends';
import { songId } from '../../core/coreSongNotes';
import { keyName, readKey } from '../../music/key';
import { sectionSpans } from '../../song/sections';
import { linePoints } from '../../song/tempoChanges';
import { arrangementLengthTicks, barOf, barStart, meterAt, timebase, type Timebase } from '../../song/time';
import type { Arrangement, ArrangementTrack } from '../../song/types';
import { isCalled, printMusic } from './music';
import { printPatch, wordsOf } from './patchText';
import { barsAsked, barsOfSections } from './sectionBars';

/** Tracks shown per page in summary views. */
const SUMMARY_PAGE_SIZE = 40;
/** Tracks shown per page when paginating full notes via `look song of="page N"`. */
export const SONG_PAGE_SIZE = 20;
/** Fast O(1) threshold above which `look patch` auto-summarizes instead of building 500 KB of text. */
const HUGE_NODES = 180;
const HUGE_TRACKS = 60;
/** Maximum matching nodes printed in a `look patch of="<query>"` search before hinting to narrow. */
const MAX_SEARCH_NODES = 60;

const short = (value: number) => String(Math.round(value * 1000) / 1000);
const nameOf = (track: ArrangementTrack) => track.id ?? track.ref;
const plainKey = (key: NonNullable<ReturnType<typeof readKey>>) => keyName(key).replace('♯', '#').replace('♭', 'b');
const meterLine = ({ meters }: Timebase): string => `meter ${meters.map(({ bar, beatsPerBar, unit }) => `${meters.length > 1 ? `${bar}=` : ''}${beatsPerBar}/${unit}`).join(' ')}`;
const placeOf = (tb: Timebase, tick: number) => {
    const beat = (tick - barStart(tb, tick)) / meterAt(tb, tick).ticksPerBeat + 1;
    return `${barOf(tb, tick)}${beat === 1 ? '' : `.${short(beat)}`}`;
};

export type SongLookQuery =
    | { mode: 'full' }
    | { mode: 'summary'; page: number }
    | { mode: 'page'; page: number; bars?: [number, number] }
    | { mode: 'filter'; bars?: [number, number]; tracks?: ArrangementTrack[] }
    | { error: string };

/** Match a single track name token against the song's tracks (exact id/name/shared/ref, then case-insensitive). */
function findTrackToken(song: Arrangement, token: string): ArrangementTrack | undefined {
    const lower = token.toLowerCase();
    return song.tracks.find((t) => isCalled(t, token))
        ?? song.tracks.find((t) => songId(nameOf(t)).toLowerCase() === lower || (t.name?.toLowerCase() === lower) || t.ref.toLowerCase() === lower);
}

/** Parse `look song` `of`: supports bars/sections, `summary [page N]`, `page N [bars]`, or `<track[, track]> [bars|section]`. */
export function parseSongLook(of: string, song: Arrangement): SongLookQuery {
    const raw = of.trim();
    if (!raw) return { mode: 'full' };

    const summaryMatch = /^summary(?:\s+(?:page\s+)?([1-9]\d*))?$/i.exec(raw);
    if (summaryMatch) return { mode: 'summary', page: summaryMatch[1] ? Number(summaryMatch[1]) : 1 };

    const pageMatch = /^page\s+([1-9]\d*)(?:\s+(.+))?$/i.exec(raw);
    if (pageMatch) {
        const page = Number(pageMatch[1]);
        const rest = pageMatch[2]?.trim();
        if (!rest) return { mode: 'page', page };
        const bars = barsAsked(rest, barsOfSections(song));
        if (typeof bars === 'string') return { error: bars };
        return { mode: 'page', page, bars };
    }

    const sections = barsOfSections(song);
    // Try pure bar range or section name first so existing callers keep exact behavior.
    const directBars = barsAsked(raw, sections);
    if (typeof directBars !== 'string') return { mode: 'filter', bars: directBars };

    const matchTracks = (part: string): { matched: ArrangementTrack[]; unknown: string[] } => {
        const tokens = part.split(',').map((s) => s.trim()).filter(Boolean);
        const matched: ArrangementTrack[] = [];
        const seen = new Set<ArrangementTrack>();
        const unknown: string[] = [];
        for (const token of tokens) {
            const track = findTrackToken(song, token);
            if (track) {
                if (!seen.has(track)) {
                    seen.add(track);
                    matched.push(track);
                }
            } else {
                unknown.push(token);
            }
        }
        return { matched, unknown };
    };

    // 1. Try matching the entire string as track name(s) first (handles numbered names like "Inst 2" or "Track 1, Track 2").
    const wholeTracks = matchTracks(raw);
    if (wholeTracks.matched.length && !wholeTracks.unknown.length) return { mode: 'filter', tracks: wholeTracks.matched };

    // 2. Try stripping a trailing two-bar range ("Inst 2 5 8", "lead, bass 5-8", "lead 5 to 8") or single bar ("Inst 2 5").
    const rangePatterns = [
        /^(.+)\s+([1-9]\d{0,4}\s*(?:-|to|\s)\s*[1-9]\d{0,4})$/,
        /^(.+)\s+([1-9]\d{0,4})$/,
    ];
    for (const pattern of rangePatterns) {
        const m = pattern.exec(raw);
        if (!m) continue;
        const candidateBars = barsAsked(m[2]!, sections);
        if (typeof candidateBars === 'string') continue;
        const { matched, unknown } = matchTracks(m[1]!.replace(/,\s*$/, '').trim());
        if (matched.length && !unknown.length) return { mode: 'filter', bars: candidateBars, tracks: matched };
    }

    // 3. Try stripping a trailing section name ("lead, bass Chorus", "Inst 2 Verse").
    if (sections.length) {
        const words = raw.split(/\s+/);
        for (let take = 1; take < words.length; take++) {
            const tail = words.slice(words.length - take).join(' ');
            const candidate = barsAsked(tail, sections);
            if (typeof candidate === 'string') continue;
            const { matched, unknown } = matchTracks(words.slice(0, words.length - take).join(' ').replace(/,\s*$/, '').trim());
            if (matched.length && !unknown.length) return { mode: 'filter', bars: candidate, tracks: matched };
        }
    }

    if (wholeTracks.matched.length && wholeTracks.unknown.length) {
        return { error: `there is no track ${wholeTracks.unknown.join(', ')} (matched: ${wholeTracks.matched.map((t) => songId(nameOf(t))).join(', ')})` };
    }

    // Neither a valid bar/section nor a valid track: keep the original section error text for compatibility.
    return { error: `${directBars} (or pass track names like "lead, bass 1 8", or "summary")` };
}

/** Fast O(1) check for patches/songs large enough to warrant auto-summarization over blind truncation. */
export function isHugePatch(model: CoreModel, song: Arrangement | null): boolean {
    return model.patch.nodes.size > HUGE_NODES || (song?.tracks.length ?? 0) > HUGE_TRACKS;
}

/** Compact, token-efficient summary of a song's structure and paginated track roster. */
export function printSongSummary(
    song: Arrangement,
    looping: boolean,
    kindOf: (node: string) => string | undefined,
    sends: ReturnType<typeof sendsOf> = new Map(),
    page = 1,
): string {
    const tb = timebase(song);
    const totalTicks = arrangementLengthTicks(song);
    const totalBars = totalTicks > 0 ? barOf(tb, Math.max(0, totalTicks - 1)) : 0;
    const sharedTracks = song.tracks.filter((t) => t.shared);
    const normalTracks = song.tracks.filter((t) => !t.shared);

    let totalNotes = 0;
    let totalAudioClips = 0;
    for (const track of normalTracks) {
        for (const clip of track.clips) {
            if (clip.mute) continue;
            const source = song.sources?.[clip.sourceId];
            if (source?.kind === 'midi') totalNotes += source.notes.length;
            else if (source?.kind === 'audio') totalAudioClips++;
        }
    }

    const lines: string[] = [
        `# Song summary: ${normalTracks.length} tracks${sharedTracks.length ? `, ${sharedTracks.length} shared effects` : ''}, ${totalBars} bars, ${totalNotes} MIDI notes${totalAudioClips ? `, ${totalAudioClips} recordings` : ''}`,
        song.tempos ? `tempo ${linePoints(song.tempos).map(({ tick, bpm }) => `${placeOf(tb, tick)}=${short(bpm)}`).join(' ')}` : `tempo ${short(song.tempoBpm)}`,
    ];
    if (meterLine(tb) !== 'meter 4/4') lines.push(meterLine(tb));
    const key = readKey(song.key);
    if (key) lines.push(`key ${plainKey(key)}`);
    const loop = song.locations?.find((location) => location.kind === 'loop' && location.endTick !== undefined);
    if (loop && looping) lines.push(`loop ${barOf(tb, loop.startTick)} ${barOf(tb, loop.endTick! - 1)}`);

    const sections = sectionSpans(song.locations ?? [], totalTicks);
    for (const { location, fromTick, toTick } of sections) {
        lines.push(`section ${barOf(tb, fromTick)} ${barOf(tb, toTick - 1)} ${location.name}`);
    }

    for (const track of sharedTracks) {
        const id = songId(nameOf(track));
        const there = [...sends.get(id) ?? []].flatMap(([from, all]) => all.map((send) => ({ ...send, from })));
        const preview = there.slice(0, 8).map(({ from, amount }) => `${from}=${short(amount)}`).join(' ');
        const more = there.length > 8 ? ` (+${there.length - 8} more)` : '';
        lines.push(`# shared ${track.name ?? id} (${id}): ${preview || 'no sends'}${more}`);
    }

    const totalPages = Math.max(1, Math.ceil(normalTracks.length / SUMMARY_PAGE_SIZE));
    const clampedPage = Math.max(1, Math.min(page, totalPages));
    const startIdx = (clampedPage - 1) * SUMMARY_PAGE_SIZE;
    const slice = normalTracks.slice(startIdx, startIdx + SUMMARY_PAGE_SIZE);

    if (normalTracks.length) {
        lines.push(`# Tracks ${startIdx + 1}-${startIdx + slice.length} of ${normalTracks.length} (page ${clampedPage}/${totalPages}):`);
        for (const track of slice) {
            const id = songId(nameOf(track));
            const kind = kindOf(track.ref);
            let minTick = Infinity;
            let maxTick = -Infinity;
            let notes = 0;
            let recordings = 0;
            for (const clip of track.clips) {
                if (clip.mute) continue;
                if (clip.startTick < minTick) minTick = clip.startTick;
                const end = clip.startTick + clip.lengthTick;
                if (end > maxTick) maxTick = end;
                const source = song.sources?.[clip.sourceId];
                if (source?.kind === 'midi') notes += source.notes.length;
                else if (source?.kind === 'audio') recordings++;
            }
            const span = minTick < maxTick ? `bars ${barOf(tb, minTick)}-${barOf(tb, Math.max(minTick, maxTick - 1))}` : 'empty';
            const content = [notes ? `${notes} notes` : '', recordings ? `${recordings} rec` : ''].filter(Boolean).join(', ') || 'no notes';
            const flags = [
                track.gainDb ? `gain ${short(track.gainDb)} dB` : '',
                track.pan ? `pan ${short(track.pan)}` : '',
                track.automation?.length ? `${track.automation.length} auto` : '',
                track.mute ? 'muted' : '',
                track.solo ? 'solo' : '',
            ].filter(Boolean);
            const label = track.name && track.name.toLowerCase() !== id.toLowerCase() ? ` "${track.name}"` : '';
            lines.push(`  ${id} -> ${track.ref}${kind ? ` (${kind})` : ''}${label}: ${span}, ${content}${flags.length ? ` [${flags.join(', ')}]` : ''}`);
        }
    }

    const hints: string[] = [];
    if (totalPages > 1) hints.push(`next page: look song of="summary page ${clampedPage < totalPages ? clampedPage + 1 : 1}"`);
    hints.push('inspect notes: look song of="<track1>, <track2> <first bar> <last bar>" or look song of="<Section>"');
    lines.push(`# ${hints.join(' | ')}`);
    return lines.join('\n');
}

/** Compact summary of a huge patch (nodes by kind, groups, song outline, waits). */
export function printPatchSummary(
    model: CoreModel,
    insides: ReadonlyMap<string, CoreInside>,
    song: Arrangement | null,
    loopEnabled: boolean,
    waits: string,
    page = 1,
): string {
    const hidden = backstage(model.patch, model.layout, model.song);
    const visibleNodes: Array<[string, { kind: string; sets: Map<string, string> }]> = [];
    const kindCounts = new Map<string, number>();
    const groups: string[] = [];

    for (const [id, node] of model.patch.nodes) {
        if (hidden.has(id)) continue;
        visibleNodes.push([id, node]);
        kindCounts.set(node.kind, (kindCounts.get(node.kind) ?? 0) + 1);
        if (isGroupKind(model.kinds.get(node.kind))) groups.push(id);
    }

    const topKinds = [...kindCounts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 12)
        .map(([kind, n]) => `${kind} x${n}`);
    const moreKinds = kindCounts.size > 12 ? `, +${kindCounts.size - 12} other kinds` : '';

    const lines: string[] = [
        `# Patch summary: ${visibleNodes.length} nodes, ${model.patch.wires.size} wires${groups.length ? `, ${groups.length} groups (${groups.slice(0, 10).join(', ')}${groups.length > 10 ? ', ...' : ''})` : ''}`,
        `# Kinds: ${topKinds.join(', ')}${moreKinds}`,
    ];

    if (song?.tracks.length) {
        lines.push(printSongSummary(song, loopEnabled, (id) => model.patch.nodes.get(id)?.kind, sendsOf(model.patch), page));
    } else if (visibleNodes.length) {
        const totalPages = Math.max(1, Math.ceil(visibleNodes.length / SUMMARY_PAGE_SIZE));
        const clampedPage = Math.max(1, Math.min(page, totalPages));
        const startIdx = (clampedPage - 1) * SUMMARY_PAGE_SIZE;
        const slice = visibleNodes.slice(startIdx, startIdx + SUMMARY_PAGE_SIZE);
        lines.push(`# Nodes ${startIdx + 1}-${startIdx + slice.length} of ${visibleNodes.length} (page ${clampedPage}/${totalPages}):`);
        for (const [id, node] of slice) {
            const name = model.layout && givenName(model.layout, id);
            const called = name && name !== wordsOf(id) ? ` # called ${name}` : '';
            lines.push(`node ${id} ${node.kind}${called}`);
        }
        if (totalPages > 1) lines.push(`# Next page: look patch of="summary page ${clampedPage < totalPages ? clampedPage + 1 : 1}"`);
    }

    if (waits) lines.push(waits);
    lines.push('# Search nodes/wires: look patch of="<word>" | One node: look node of="<id>" | Inside group: look patch of="<group>"');
    // Keep insides parameter referenced for future nested group stats
    void insides;
    return lines.join('\n');
}

/** Search nodes, wires, and matching tracks in a patch by word(s) or `summary [page N]`. */
export function printPatchFiltered(
    model: CoreModel,
    insides: ReadonlyMap<string, CoreInside>,
    song: Arrangement | null,
    loopEnabled: boolean,
    of: string,
    waits: string,
): string {
    const raw = of.trim();
    const summaryMatch = /^summary(?:\s+(?:page\s+)?([1-9]\d*))?$/i.exec(raw);
    if (summaryMatch) {
        return printPatchSummary(model, insides, song, loopEnabled, waits, summaryMatch[1] ? Number(summaryMatch[1]) : 1);
    }

    const words = raw.toLowerCase().split(/[\s,]+/).filter(Boolean);
    const hidden = backstage(model.patch, model.layout, model.song);
    const matchedIds = new Set<string>();
    const nodeLines: string[] = [];

    for (const [id, node] of model.patch.nodes) {
        if (hidden.has(id)) continue;
        const given = model.layout ? givenName(model.layout, id) : undefined;
        const hay = `${id} ${node.kind} ${given ?? ''}`.toLowerCase();
        if (!words.some((w) => hay.includes(w))) continue;
        matchedIds.add(id);
        if (nodeLines.length < MAX_SEARCH_NODES) {
            const called = given && given !== wordsOf(id) ? [`# called ${given}`] : [];
            nodeLines.push([`node ${id} ${node.kind}`, ...[...node.sets].map(([port, value]) => `${port}=${value}`), ...called].join(' '));
        }
    }

    // Also include matching tracks from the song even if the query matched a track name rather than node id.
    const matchedTracks = (song?.tracks ?? []).filter((track) => {
        const sid = songId(nameOf(track));
        const hay = `${sid} ${track.name ?? ''} ${track.ref}`.toLowerCase();
        return words.some((w) => hay.includes(w)) || matchedIds.has(track.ref);
    });
    for (const track of matchedTracks) {
        if (!hidden.has(track.ref) && !matchedIds.has(track.ref)) {
            const node = model.patch.nodes.get(track.ref);
            if (node) {
                matchedIds.add(track.ref);
                if (nodeLines.length < MAX_SEARCH_NODES) {
                    nodeLines.push([`node ${track.ref} ${node.kind}`, ...[...node.sets].map(([port, value]) => `${port}=${value}`)].join(' '));
                }
            }
        }
    }

    if (!matchedIds.size && !matchedTracks.length) {
        return `No node or track matches "${raw}". Use \`look patch of="summary"\` for an overview.`;
    }

    const wireLines: string[] = [];
    const seenWires = new Set<string>();
    const addWire = (from: string, to: string) => {
        const fromNode = splitRef(from)[0];
        const toNode = splitRef(to)[0];
        if (!matchedIds.has(fromNode) && !matchedIds.has(toNode)) return;
        const line = `wire ${from} -> ${to}`;
        if (!seenWires.has(line)) {
            seenWires.add(line);
            wireLines.push(line);
        }
    };
    for (const [to, from] of model.patch.wires) {
        if (hidden.has(splitRef(to)[0]) || hidden.has(splitRef(from)[0])) continue;
        addWire(from, to);
    }
    for (const { from, to } of throughCables(model.patch, hidden)) addWire(from, to);

    const out: string[] = [
        `# Patch filter "${raw}": ${matchedIds.size} matching node${matchedIds.size === 1 ? '' : 's'}, ${wireLines.length} wire${wireLines.length === 1 ? '' : 's'}${matchedTracks.length ? `, ${matchedTracks.length} track${matchedTracks.length === 1 ? '' : 's'}` : ''}`,
        ...nodeLines,
    ];
    if (matchedIds.size > MAX_SEARCH_NODES) {
        out.push(`# ...and ${matchedIds.size - MAX_SEARCH_NODES} more matching nodes; narrow your search or use look patch of="summary"`);
    }
    out.push(...wireLines.slice(0, MAX_SEARCH_NODES * 2));
    if (wireLines.length > MAX_SEARCH_NODES * 2) {
        out.push(`# ...and ${wireLines.length - MAX_SEARCH_NODES * 2} more wires`);
    }

    // If a matched node is a group, print its inside patch directly without rebuilding the full top-level patch.
    const seenKinds = new Map<string, string>();
    for (const id of matchedIds) {
        const node = model.patch.nodes.get(id);
        const groupKind = node && model.kinds.get(node.kind);
        if (!node || !groupKind || !isGroupKind(groupKind)) continue;
        const inside = insides.get(node.kind);
        if (!inside) continue;
        const twin = seenKinds.get(node.kind);
        if (twin) {
            out.push(`# inside ${id} is the same as inside ${twin}, and changes with it`);
            continue;
        }
        seenKinds.set(node.kind, id);
        const prefix = `${id}/`;
        const leads = [
            ...groupKind.in.flatMap((port) => (port.inside ?? []).map((lead) => `wire ${PANEL_IN}.${port.name} -> ${lead}`)),
            ...groupKind.out.flatMap((port) => (port.inside ?? []).map((lead) => `wire ${lead} -> ${PANEL_OUT}.${port.name}`)),
        ];
        const innerLines = [printPatch({ patch: inside.patch, layout: inside.layout }), ...leads]
            .join('\n')
            .split('\n')
            .filter(Boolean)
            .map((line) => line.replace(/^node /, `node ${prefix}`).replace(/^wire (\S+) -> (\S+)$/, `wire ${prefix}$1 -> ${prefix}$2`));
        out.push([`# inside ${id}`, ...innerLines].join('\n'));
    }

    if (song && matchedTracks.length) {
        if (matchedTracks.length <= 8) {
            out.push(printMusic(song, loopEnabled, (id) => model.patch.nodes.get(id)?.kind, sendsOf(model.patch), undefined, matchedTracks));
        } else {
            out.push(`# ${matchedTracks.length} matching tracks (first 16): ${matchedTracks.slice(0, 16).map((t) => songId(nameOf(t))).join(', ')}. Use \`look song of="<track> 1 8"\` for notes.`);
        }
    }
    if (waits) out.push(waits);
    return out.join('\n');
}
