/**
 * The import report and the core's relink sheet load when first needed, not
 * with the page: each one still shows when it is asked for.
 */

import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ReportHosts } from '../ReportHosts';
import { useImportReport } from '../importReportStore';
import { useCoreRelink } from '../coreRelinkStore';
import type { ImportReport } from '../../../core/importOld';


const report: ImportReport = {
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
};

afterEach(() => {
    act(() => {
        useImportReport.getState().close();
        useCoreRelink.getState().close();
    });
});

describe('the reports that load when first needed', () => {
    it('shows the import report once there is one', async () => {
        render(<ReportHosts />);
        expect(screen.queryByRole('region', { name: 'Imported two-takes' })).not.toBeInTheDocument();
        act(() => useImportReport.getState().show(report));
        expect(await screen.findByRole('region', { name: 'Imported two-takes' })).toBeInTheDocument();
    });

    it('shows the relink sheet when it is opened', async () => {
        render(<ReportHosts />);
        act(() => useCoreRelink.getState().show());
        expect(await screen.findByRole('region', { name: 'Missing samples' })).toBeInTheDocument();
    });
});
