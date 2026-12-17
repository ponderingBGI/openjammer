/**
 * The import report and the core's relink sheet load when first needed, not
 * with the page: the menu bar still shows each one when it is asked for.
 */

import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppMenuBar } from '../AppMenuBar';
import { useImportReport } from '../../Dialogs/importReportStore';
import { useCoreRelink } from '../../Dialogs/coreRelinkStore';
import type { ImportReport } from '../../../core/importOld';

const core = vi.hoisted(() => ({ on: false }));

vi.mock('../../../audio/executor', () => ({
    getExecutor: () => ({ capturePluginStates: vi.fn() }),
    isTauri: () => false,
}));

vi.mock('../../../core/coreSwitch', async (original) => ({
    ...(await original<typeof import('../../../core/coreSwitch')>()),
    isCoreMode: () => core.on,
}));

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
    core.on = false;
    act(() => {
        useImportReport.getState().close();
        useCoreRelink.getState().close();
    });
});

describe('the dialogs the menu bar loads when first needed', () => {
    it('shows the import report once there is one', async () => {
        render(<AppMenuBar />);
        expect(screen.queryByRole('dialog', { name: 'Imported two-takes' })).not.toBeInTheDocument();
        act(() => useImportReport.getState().show(report));
        expect(await screen.findByRole('dialog', { name: 'Imported two-takes' })).toBeInTheDocument();
    });

    it('shows the relink sheet on the core when it is opened', async () => {
        core.on = true;
        render(<AppMenuBar />);
        act(() => useCoreRelink.getState().show());
        expect(await screen.findByRole('dialog', { name: 'Missing samples' })).toBeInTheDocument();
    });
});
