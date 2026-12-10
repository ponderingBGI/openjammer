/**
 * The page's project name in the top bar: renamed in place by a click, but
 * only shown in a tab that has the project read only (open in another tab).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('../../../core/coreSwitch', () => ({ inWebCore: () => true }));

import { WebProjectBar } from '../WebProjectBar';
import { useWebProject, type WebProjectActions } from '../../../core/web/webProjectStore';

const refuse = () => Promise.reject(new Error('not in this test'));
const actions: WebProjectActions = { create: refuse, open: refuse, rename: vi.fn(refuse), nameVersion: refuse, back: refuse, importOld: refuse, createFrom: refuse };

afterEach(() => {
    cleanup();
    useWebProject.setState({ name: null, save: null, actions: null });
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
});
