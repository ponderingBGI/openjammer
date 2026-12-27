import { describe, expect, it } from 'vitest';
import type { CoreModel } from '../../../core/projection';
import type { CoreDoc, Kind } from '../../../core/protocol';
import type { Arrangement, ArrangementTrack } from '../../../song/types';
import { isHugePatch, parseSongLook, printPatchFiltered, printPatchSummary, printSongSummary } from '../lookSummary';
import { printMusic } from '../music';

function makeSong(numTracks: number, bars = 16): { song: Arrangement; model: CoreModel } {
    const ppq = 960;
    const bar = ppq * 4;
    const sources: NonNullable<Arrangement['sources']> = {};
    const tracks: ArrangementTrack[] = [];
    const nodes = new Map<string, { kind: string; sets: Map<string, string> }>();
    const wires = new Map<string, string>();
    nodes.set('out', { kind: 'audio.out', sets: new Map() });
    nodes.set('room', { kind: 'audio.reverb', sets: new Map([['size', '0.7']]) });
    wires.set('out.audio', 'room.audio');

    for (let t = 0; t < numTracks; t++) {
        const srcId = `src:midi:t${t}`;
        const notes = [];
        for (let b = 0; b < bars; b++) {
            notes.push(
                { id: `n-${t}-${b}-0`, tick: b * bar, durTick: ppq, pitch: 48 + (t % 24), vel: 96 },
                { id: `n-${t}-${b}-1`, tick: b * bar + ppq, durTick: ppq, pitch: 52 + (t % 24), vel: 96 },
                { id: `n-${t}-${b}-2`, tick: b * bar + ppq * 2, durTick: ppq, pitch: 55 + (t % 24), vel: 96 },
                { id: `n-${t}-${b}-3`, tick: b * bar + ppq * 3, durTick: ppq, pitch: 60 + (t % 24), vel: 96 },
            );
        }
        sources[srcId] = { id: srcId, kind: 'midi', name: `Track ${t}`, notes, lengthTick: bars * bar };
        const ref = t === 0 ? 'lead' : t === 1 ? 'bass' : `inst_${t}`;
        const id = t === 0 ? 'lead' : t === 1 ? 'bass' : `track-${t}`;
        tracks.push({
            id,
            ref,
            name: t === 0 ? 'Lead' : t === 1 ? 'Bass' : `Inst ${t}`,
            gainDb: t === 0 ? -3 : 0,
            clips: [{ id: `clip_${t}`, sourceId: srcId, startTick: 0, lengthTick: bars * bar }],
        });
        nodes.set(ref, { kind: t % 5 === 0 ? 'audio.pluck' : 'audio.poly', sets: new Map() });
        wires.set(`room.audio`, `${ref}.audio`);
    }

    const song: Arrangement = {
        name: 'Orchestra',
        tempoBpm: 120,
        ppq,
        timeSignature: [4, 4],
        key: 'C major',
        graph: { nodes: [], connections: [] },
        tracks,
        sources,
        locations: [
            { id: 'loc-1', name: 'Intro', kind: 'section', startTick: 0 },
            { id: 'loc-2', name: 'Verse', kind: 'section', startTick: 4 * bar },
            { id: 'loc-3', name: 'Chorus', kind: 'section', startTick: 8 * bar },
        ],
    };
    const kinds = new Map<string, Kind>([
        ['audio.poly', { id: 'audio.poly', dir: '', in: [{ name: 'notes', flow: 'event', type: 'note' }], out: [{ name: 'audio', flow: 'stream', type: 'audio' }] }],
        ['audio.pluck', { id: 'audio.pluck', dir: '', in: [{ name: 'notes', flow: 'event', type: 'note' }], out: [{ name: 'audio', flow: 'stream', type: 'audio' }] }],
        ['audio.reverb', { id: 'audio.reverb', dir: '', in: [{ name: 'audio', flow: 'stream', type: 'audio' }], out: [{ name: 'audio', flow: 'stream', type: 'audio' }] }],
        ['audio.out', { id: 'audio.out', dir: '', in: [{ name: 'audio', flow: 'stream', type: 'audio' }], out: [] }],
    ]);
    const patch: CoreDoc = { nodes, wires };
    const model = { patch, kinds, layout: { nodes: new Map(), wires: new Map() }, song: { nodes: new Map(), wires: new Map() } } as unknown as CoreModel;
    return { song, model };
}

describe('scalable look summaries and filtering', () => {
    it('parses bar ranges, sections, tracks, combined filters, summaries, and pages', () => {
        const { song } = makeSong(10, 16);
        expect(parseSongLook('', song)).toEqual({ mode: 'full' });
        expect(parseSongLook('summary', song)).toEqual({ mode: 'summary', page: 1 });
        expect(parseSongLook('summary page 3', song)).toEqual({ mode: 'summary', page: 3 });
        expect(parseSongLook('page 2', song)).toEqual({ mode: 'page', page: 2 });
        expect(parseSongLook('page 2 5 8', song)).toEqual({ mode: 'page', page: 2, bars: [5, 8] });
        expect(parseSongLook('5 8', song)).toEqual({ mode: 'filter', bars: [5, 8] });
        expect(parseSongLook('Chorus', song)).toEqual({ mode: 'filter', bars: [9, 16] });

        const leadOnly = parseSongLook('lead', song);
        expect(leadOnly).toMatchObject({ mode: 'filter' });
        if ('mode' in leadOnly && leadOnly.mode === 'filter') expect(leadOnly.tracks?.map((t) => t.id)).toEqual(['lead']);

        const combo = parseSongLook('lead, bass 5 8', song);
        expect(combo).toMatchObject({ mode: 'filter', bars: [5, 8] });
        if ('mode' in combo && combo.mode === 'filter') expect(combo.tracks?.map((t) => t.id)).toEqual(['lead', 'bass']);

        const trackSection = parseSongLook('lead, bass Chorus', song);
        expect(trackSection).toMatchObject({ mode: 'filter', bars: [9, 16] });
        if ('mode' in trackSection && trackSection.mode === 'filter') expect(trackSection.tracks?.map((t) => t.id)).toEqual(['lead', 'bass']);

        // Numbered track names ("Inst 2") alone, with a single bar, and with a bar range.
        const numberedOnly = parseSongLook('Inst 2', song);
        expect(numberedOnly).toMatchObject({ mode: 'filter' });
        if ('mode' in numberedOnly && numberedOnly.mode === 'filter') {
            expect(numberedOnly.bars).toBeUndefined();
            expect(numberedOnly.tracks?.map((t) => t.id)).toEqual(['track-2']);
        }
        const numberedOneBar = parseSongLook('Inst 2 5', song);
        expect(numberedOneBar).toMatchObject({ mode: 'filter', bars: [5, 5] });
        if ('mode' in numberedOneBar && numberedOneBar.mode === 'filter') expect(numberedOneBar.tracks?.map((t) => t.id)).toEqual(['track-2']);

        const numberedRange = parseSongLook('Inst 2 5 8', song);
        expect(numberedRange).toMatchObject({ mode: 'filter', bars: [5, 8] });
        if ('mode' in numberedRange && numberedRange.mode === 'filter') expect(numberedRange.tracks?.map((t) => t.id)).toEqual(['track-2']);

        // Unknown section preserves "no section <name>" wording for compatibility.
        const bad = parseSongLook('Bridge', song);
        expect('error' in bad && bad.error).toContain('no section Bridge');
    });

    it('summarizes a 1,000-track song compactly well under 10 KB with pagination', () => {
        const { song, model } = makeSong(1000, 16);
        expect(isHugePatch(model, song)).toBe(true);

        const summary1 = printSongSummary(song, false, (id) => model.patch.nodes.get(id)?.kind, new Map(), 1);
        expect(summary1.length).toBeLessThan(6_000);
        expect(summary1).toContain('# Song summary: 1000 tracks, 16 bars, 64000 MIDI notes');
        expect(summary1).toContain('section 1 4 Intro');
        expect(summary1).toContain('section 9 16 Chorus');
        expect(summary1).toContain('# Tracks 1-40 of 1000 (page 1/25):');
        expect(summary1).toContain('lead -> lead (audio.pluck): bars 1-16, 64 notes [gain -3 dB]');
        expect(summary1).toContain('look song of="summary page 2"');

        const summary2 = printSongSummary(song, false, (id) => model.patch.nodes.get(id)?.kind, new Map(), 2);
        expect(summary2).toContain('# Tracks 41-80 of 1000 (page 2/25):');
        expect(summary2).toContain('track-40 -> inst_40');

        const patchSum = printPatchSummary(model, new Map(), song, false, '', 1);
        expect(patchSum.length).toBeLessThan(8_000);
        expect(patchSum).toContain('# Patch summary: 1002 nodes');
        expect(patchSum).toContain('audio.poly x800');
        expect(patchSum).toContain('audio.pluck x200');
    });

    it('filters patch nodes/wires/tracks by search word and filters printMusic to chosen tracks & bars', () => {
        const { song, model } = makeSong(500, 16);
        const reverb = printPatchFiltered(model, new Map(), song, false, 'reverb', '');
        expect(reverb).toContain('node room audio.reverb size=0.7');
        expect(reverb).toContain('wire');
        expect(reverb.length).toBeLessThan(4_000);

        const lead = printPatchFiltered(model, new Map(), song, false, 'lead', '');
        expect(lead).toContain('node lead audio.pluck');
        expect(lead).toContain('track lead -> lead');
        expect(lead).toContain('notes lead 1');
        expect(lead).not.toContain('track-100');

        const slice = printMusic(song, false, (id) => model.patch.nodes.get(id)?.kind, new Map(), [5, 8], [song.tracks[0]!, song.tracks[1]!]);
        expect(slice).toContain('section 5 8 Verse');
        expect(slice).toContain('notes lead 5');
        expect(slice).toContain('notes bass 5');
        expect(slice).not.toContain('track-2');
        expect(slice.length).toBeLessThan(1_000);
    });
});
