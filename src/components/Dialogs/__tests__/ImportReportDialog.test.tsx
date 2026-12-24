/**
 * The import report names the song that came: each track with the node it is
 * and the instrument it plays, what the tracks hold, and the clock they run on.
 */

import { act, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ImportReportDialog } from '../ImportReportDialog';
import { useImportReport } from '../importReportStore';
import type { ImportReport } from '../../../core/importOld';

const report = (song?: ImportReport['song']): ImportReport => ({
    name: 'two-takes',
    format: 'workflow',
    version: '1',
    carried: [{ old: 'song:keys-voice', type: 'instrument', id: 'keys-voice', kind: 'synth.gm' }],
    groups: [],
    dropped: [],
    lost: [],
    added: [],
    folded: 0,
    merged: 0,
    refused: [],
    song,
});

afterEach(() => act(() => useImportReport.getState().close()));

describe('the import report', () => {
    it('lists the song: its tracks, what they hold and the transport', () => {
        act(() =>
            useImportReport.getState().show(
                report({
                    name: 'Two takes',
                    tracks: [
                        { id: 'keys', name: 'Keys', plays: 'keys-voice' },
                        { id: 'vox', name: 'Vox' },
                    ],
                    clips: 3,
                    notes: 8,
                    sounds: 1,
                    locations: 2,
                    lanes: 2,
                    tempo: '92 BPM in 3/4',
                    transport: 'transport',
                    transportMade: true,
                    joined: false,
                }),
            ),
        );
        render(<ImportReportDialog />);
        const section = screen.getByRole('region', { name: 'The song' });
        expect(section.textContent).toMatch(/Two takes: now the timeline, Tab opens it\./);
        expect(section.textContent).toMatch(/3 clips, 8 notes, 1 sound, 2 locations, 2 automation lanes\. 92 BPM in 3\/4 on transport \(new\)\./);
        const tracks = within(section).getByRole('list', { name: 'Tracks' });
        expect(tracks.textContent).toMatch(/Keys.*track node keys, plays keys-voice/);
        expect(tracks.textContent).toMatch(/Vox.*track node vox, its own sound/);
    });

    it('says when the song joined one the patch had', () => {
        act(() =>
            useImportReport.getState().show(
                report({
                    name: 'Beat',
                    tracks: [{ id: 'kit', name: 'Kit', plays: 'drums' }],
                    clips: 1,
                    notes: 1,
                    sounds: 0,
                    locations: 0,
                    lanes: 0,
                    tempo: '96 BPM in 4/4',
                    transport: 'clock',
                    transportMade: false,
                    joined: true,
                }),
            ),
        );
        render(<ImportReportDialog />);
        const section = screen.getByRole('region', { name: 'The song' });
        expect(section.textContent).toMatch(/Beat: added after the tracks here\. 1 clip, 1 note\. 96 BPM in 4\/4 on clock\./);
        expect(section.textContent).not.toMatch(/\(new\)/);
    });

    it('names each sound a project of another program lost, under why', () => {
        act(() => useImportReport.getState().show({ name: 'Night', tracks: 3, clips: 1, lost: ['Choir: nothing is on it, so it stayed behind.'], missing: [{ name: 'kick.wav', why: 'Not in the folder' }, { name: 'long.wav', why: 'it is larger than 256 MiB' }, { name: 'hat.wav', why: 'Not in the folder' }] }));
        render(<ImportReportDialog />);
        expect(screen.getByRole('region', { name: 'Imported Night' }).textContent).toContain('3 tracks, 1 clip. 3 sounds missing.');
        expect(screen.getByRole('region', { name: 'Missing sounds' }).textContent).toBe('Missing soundsNot in the folderkick.wavhat.wavit is larger than 256 MiBlong.wav');
        expect(screen.getByRole('region', { name: 'Not as it was there' }).textContent).toContain('Choir');
    });

    it('has no song section when the file had no song', () => {
        act(() => useImportReport.getState().show(report()));
        render(<ImportReportDialog />);
        expect(screen.queryByRole('region', { name: 'The song' })).toBeNull();
    });
});
