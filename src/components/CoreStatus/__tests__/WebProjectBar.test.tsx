/**
 * The page's project name in the top bar: renamed in place by a click, but
 * only shown in a tab that has the project read only (open in another tab).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('../../../core/coreSwitch', () => ({ inWebCore: () => true }));

import { WebProjectBar } from '../WebProjectBar';
import { useWebProject, type WebProjectActions } from '../../../core/web/webProjectStore';
import { buildPaletteCtx } from '../../../store/actionContext';
import { useArrangementStore } from '../../../store/arrangementStore';
import { getCommand } from '../../../store/commandRegistry';

const refuse = () => Promise.reject(new Error('not in this test'));
const actions: WebProjectActions = { create: refuse, open: refuse, rename: vi.fn(refuse), throwAway: refuse, bringBack: refuse, nameVersion: refuse, back: refuse, importOld: refuse, createFrom: refuse, look: refuse, lookAtExample: refuse };

afterEach(() => {
    cleanup();
    useWebProject.setState({ name: null, save: null, actions: null, versions: [], update: null });
    useArrangementStore.setState({ isRecording: false });
});

describe('WebProjectBar', () => {
    it('offers to rename the project of the tab that holds it', () => {
        useWebProject.setState({ name: 'Wobble', save: 'saved', actions });
        render(<WebProjectBar />);
        expect(screen.getByTestId('web-project-name')).toBeTruthy();
    });

    it('only shows the name in a read-only tab', () => {
        useWebProject.setState({ name: 'Wobble', save: 'readonly', actions });
        render(<WebProjectBar />);
        expect(screen.queryByTestId('web-project-name')).toBeNull();
        expect(screen.getByText('Wobble')).toBeTruthy();
        expect(screen.getByTestId('web-save-pill').textContent).toContain('Read only');
    });

    it('shows a new version that waits, and takes it on a click', () => {
        const update = vi.fn();
        useWebProject.setState({ name: 'Wobble', save: 'saved', actions });
        render(<WebProjectBar />);
        expect(screen.queryByTestId('web-update')).toBeNull();
        act(() => { useWebProject.setState({ update }); });
        fireEvent.click(screen.getByRole('button', { name: 'Update' }));
        expect(update).toHaveBeenCalledTimes(1);
    });

    it('never names one version with a name begun for another', () => {
        const nameVersion = vi.fn(() => Promise.resolve());
        const versions = [
            { id: 'b', time: 2_000, summary: 'Moved', more: 0 },
            { id: 'a', time: 1_000, summary: 'Set value', more: 0 },
        ];
        useWebProject.setState({ name: 'Wobble', save: 'saved', actions: { ...actions, nameVersion }, versions });
        render(<WebProjectBar />);
        fireEvent.click(screen.getByRole('button', { name: 'Versions' }));
        const [newest, older] = screen.getAllByTestId('web-version');
        fireEvent.click(older!);
        fireEvent.click(screen.getByRole('button', { name: 'Name' }));
        fireEvent.change(screen.getByLabelText('Version name'), { target: { value: 'For a' } });
        fireEvent.click(newest!);
        expect(screen.queryByLabelText('Version name')).toBeNull();
        fireEvent.keyDown(older!, { key: 'Enter' });
        expect(screen.queryByLabelText('Version name')).toBeNull();
        expect(nameVersion).not.toHaveBeenCalled();
    });

    it('opens its versions by name, with the keys in the list', () => {
        useWebProject.setState({ name: 'Wobble', save: 'saved', actions, versions: [{ id: 'a', time: 1_000, summary: 'Moved', more: 0 }] });
        render(<WebProjectBar />);
        act(() => { getCommand('app.project.versions')!.run(buildPaletteCtx()); });
        expect(document.activeElement).toBe(screen.getByTestId('web-version'));
    });

    it('does not go back to a version while the song records', () => {
        const back = vi.fn(() => Promise.resolve());
        const versions = [
            { id: 'b', time: 2_000, summary: 'Moved', more: 0 },
            { id: 'a', time: 1_000, summary: 'Set value', more: 0 },
        ];
        useWebProject.setState({ name: 'Wobble', save: 'saved', actions: { ...actions, back }, versions });
        useArrangementStore.setState({ isRecording: true });
        render(<WebProjectBar />);
        fireEvent.click(screen.getByRole('button', { name: 'Versions' }));
        fireEvent.click(screen.getAllByTestId('web-version')[1]!);
        const goBack = screen.getByRole('button', { name: 'Go back' });
        expect((goBack as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(goBack);
        expect(back).not.toHaveBeenCalled();
    });
});
