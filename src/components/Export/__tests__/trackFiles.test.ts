/** The song and a file of each of its tracks (`trackFiles.ts`). */

import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { renderLine, type RenderAsk } from '../../../core/coreRender';
import { renderedOf } from '../../../core/web/webRender';
import type { Arrangement } from '../../../song/types';
import { renderTracks, tracksToExport, zipOf } from '../trackFiles';

const clip = (id: string, more = {}) => ({ id, sourceId: 's', startTick: 0, durTick: 960, ...more });
const track = (id: string, more = {}) => ({ id, ref: id, name: id, clips: [clip(`${id}-c`)], ...more });
const song = (...tracks: unknown[]) => ({ name: 'Song', tracks, sources: {} }) as unknown as Arrangement;
const ask: RenderAsk = { length: 'song', tail: 'auto', rate: 48_000, bits: '24', format: 'wav', name: 'Song.wav' };
const made = (frames: number) => ({
    status: 'rendered' as const,
    rendered: renderedOf(`rendered seconds=1 main=2.000000 frames=${frames} rate=48000 channels=2 bits=24 format=wav bytes=4 peak=0.5 peak_db=-6 clipped=0`, 'x'),
    notes: ['a plugin is missing'],
});

describe('tracksToExport', () => {
    it('is every track heard in the song, but no group, no song to compare with, and nothing empty', () => {
        const ids = (...tracks: unknown[]) => tracksToExport(song(...tracks)).map(({ id }) => id);
        expect(ids(
            track('synths', { clips: [] }), track('lead', { into: 'synths' }), track('pad', { into: 'synths', mute: true }), track('bass'),
            track('finished', { aside: true }), track('empty', { clips: [] }), track('off', { clips: [clip('o', { mute: true })] }),
        )).toEqual(['lead', 'bass']);
        // A solo left on is what the exported song has too.
        expect(ids(track('bass'), track('drums', { solo: true }))).toEqual(['drums']);
        expect(ids(track('all', { clips: [], mute: true }), track('lead', { into: 'all' }), track('bass'))).toEqual(['bass']);
    });
});

describe('renderTracks', () => {
    it('renders the song, then each track alone, as long as the song came out to the frame', async () => {
        const lines: string[] = [];
        const heard: number[] = [];
        const outcome = await renderTracks(song(track('t:1', { name: 'Bass / DI', color: '#112233' }), track('t2', { name: 'Lead' })), ask, 'Song.wav', async (one, _, follow) => {
            lines.push(renderLine({ ...one, name: undefined }));
            follow.onProgress?.(0.5, 1);
            return made(96_000 + 12_345);
        }, { onProgress: (fraction) => heard.push(Math.round(fraction * 100)) });
        expect(lines).toEqual([
            'render song tail=auto rate=48000 bits=24 format=wav',
            'render song tail=0.257188 rate=48000 bits=24 format=wav only=t_3a1',
            'render song tail=0.257188 rate=48000 bits=24 format=wav only=t2',
        ]);
        expect(Math.round(0.257188 * 48_000)).toBe(12_345);
        expect(heard).toEqual([17, 50, 83]);
        if (outcome.status !== 'rendered') throw new Error(outcome.status);
        expect(outcome.song.fileName).toBe('Song.wav');
        expect(outcome.tracks.map(({ trackId, name, colour, fileName }) => ({ trackId, name, colour, fileName }))).toEqual([
            { trackId: 't:1', name: 'Bass / DI', colour: '#112233', fileName: '01 Bass - DI.wav' },
            { trackId: 't2', name: 'Lead', colour: undefined, fileName: '02 Lead.wav' },
        ]);
        expect(outcome.notes).toEqual(['a plugin is missing']);
    });

    it('ends at the first file that is not made, with its why', async () => {
        let n = 0;
        const outcome = await renderTracks(song(track('a'), track('b')), ask, 'Song.wav', async () => (++n === 2 ? { status: 'cancelled', notes: [] } : made(96_000)));
        expect(outcome).toEqual({ status: 'cancelled', notes: [] });
        expect(n).toBe(2);
    });
});

describe('zipOf', () => {
    it('packs the files into one folder, each whole', async () => {
        const bytes = new Uint8Array(5 * 1024 * 1024).map((_, i) => i * 7);
        const zip = await zipOf('Söng', [{ fileName: 'Söng.wav', file: new Blob([bytes]) }, { fileName: '01 Bass.wav', file: new Blob(['RIFF']) }]);
        const held = unzipSync(new Uint8Array(await zip.arrayBuffer()));
        expect(Object.keys(held)).toEqual(['Söng/Söng.wav', 'Söng/01 Bass.wav']);
        expect(Buffer.from(held['Söng/Söng.wav']!).equals(Buffer.from(bytes))).toBe(true);
        expect(new TextDecoder().decode(held['Söng/01 Bass.wav'])).toBe('RIFF');
    });
});
