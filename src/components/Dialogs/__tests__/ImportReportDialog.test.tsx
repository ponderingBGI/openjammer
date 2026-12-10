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
        expect(section.textContent).toMatch(/Two takes is the timeline beside the patch now, not a node on it\. Tab opens it\./);
        expect(section.textContent).toMatch(/Its tracks hold 3 clips, 8 notes, 1 sound, 2 locations, 2 automation lanes\. It plays at 92 BPM in 3\/4 on transport, a transport made for it\./);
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
        expect(section.textContent).toMatch(/Beat joined the song this patch already had, after its tracks\. Its tracks hold 1 clip, 1 note\. It plays at 96 BPM in 4\/4 on clock, the patch's transport\./);
    });

    it('has no song section when the file had no song', () => {
        act(() => useImportReport.getState().show(report()));
        render(<ImportReportDialog />);
        expect(screen.queryByRole('region', { name: 'The song' })).toBeNull();
    });
});
