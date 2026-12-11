/**
 * A dialog the menu bar loads when first needed whose load fails stays inside
 * the dialog: the studio around it stays up (the root error boundary never
 * sees it), the sheet closes like any dialog, and Retry imports again.
 */

import { Component, type ReactNode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppMenuBar } from '../AppMenuBar';
import { useImportReport } from '../../Dialogs/importReportStore';
import { useCoreRelink } from '../../Dialogs/coreRelinkStore';
import type { ImportReport } from '../../../core/importOld';

const core = vi.hoisted(() => ({ on: false }));
const chunk = vi.hoisted(() => ({ fail: 0, loads: { report: 0, relink: 0 } }));

vi.mock('../../../audio/executor', () => ({
    getExecutor: () => ({ capturePluginStates: vi.fn() }),
    isTauri: () => false,
}));

vi.mock('../../../core/coreSwitch', async (original) => ({
    ...(await original<typeof import('../../../core/coreSwitch')>()),
    isCoreMode: () => core.on,
}));

// A dialog chunk that fails `chunk.fail` times before it loads (a dropped network on a stage).
vi.mock('../../Dialogs/ImportReportDialog', async (original) => {
    const real = await original<typeof import('../../Dialogs/ImportReportDialog')>();
    return {
        get ImportReportDialog() {
            chunk.loads.report += 1;
            if (chunk.fail > 0) {
                chunk.fail -= 1;
                throw new Error('Failed to fetch dynamically imported module');
            }
            return real.ImportReportDialog;
        },
    };
});
vi.mock('../../Dialogs/CoreRelinkDialog', async (original) => {
    const real = await original<typeof import('../../Dialogs/CoreRelinkDialog')>();
    return {
        get CoreRelinkDialog() {
            chunk.loads.relink += 1;
            if (chunk.fail > 0) {
                chunk.fail -= 1;
                throw new Error('Failed to fetch dynamically imported module');
            }
            return real.CoreRelinkDialog;
        },
    };
});

/** Stands for the root `AppErrorBoundary`: what reaches it takes the studio down. */
class Root extends Component<{ children: ReactNode }, { down: boolean }> {
    state = { down: false };
    static getDerivedStateFromError() {
        return { down: true };
    }
    render() {
        return this.state.down ? <p>studio down</p> : this.props.children;
    }
}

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
    chunk.fail = 0;
    act(() => {
        useImportReport.getState().close();
        useCoreRelink.getState().close();
    });
});

function studio() {
    render(
        <Root>
            <AppMenuBar />
            <p>studio</p>
        </Root>,
    );
}

describe('a dialog chunk that does not load', () => {
    it('keeps the studio up, and Retry loads the import report', async () => {
        studio();
        chunk.fail = 1;
        act(() => useImportReport.getState().show(report));
        await screen.findByRole('dialog', { name: 'Imported two-takes' });
        expect(screen.queryByText('studio down')).not.toBeInTheDocument();
        expect(screen.getByText('studio')).toBeInTheDocument();
        const before = chunk.loads.report;
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        expect(await screen.findByText(/1 node imported/)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
        expect(chunk.loads.report).toBeGreaterThan(before);
        expect(screen.getByText('studio')).toBeInTheDocument();
    });

    it('closes like any dialog, and the next open of the relink sheet imports again', async () => {
        core.on = true;
        studio();
        chunk.fail = 1;
        act(() => useCoreRelink.getState().show());
        const sheet = await screen.findByRole('dialog', { name: 'Missing samples' });
        expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
        expect(screen.getByText('studio')).toBeInTheDocument();
        fireEvent.keyDown(sheet, { key: 'Escape' });
        expect(useCoreRelink.getState().open).toBe(false);
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        act(() => useCoreRelink.getState().show());
        expect(await screen.findByText(/Every sample/)).toBeInTheDocument();
        expect(screen.queryByText('studio down')).not.toBeInTheDocument();
    });
});
