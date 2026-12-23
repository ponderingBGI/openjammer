import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppMenuBar } from '../AppMenuBar';
import { useGraphStore } from '../../../store/graphStore';
import { useHistoryStore } from '../../../store/historyStore';
import { UNBOUND_KEY, useKeybindingsStore } from '../../../store/keybindingsStore';


describe('AppMenuBar shortcut labels', () => {
    beforeEach(() => useKeybindingsStore.setState({ customBindings: {} }));

    it('tracks rebound and removed keymap actions without stale File shortcuts', () => {
        useKeybindingsStore.getState().setBinding('view.zoomIn', { key: 'u', alt: true });
        useKeybindingsStore.getState().setBinding('view.zoomOut', { key: UNBOUND_KEY });
        render(<AppMenuBar />);

        fireEvent.click(screen.getByRole('button', { name: /^View/ }));
        expect(screen.getByText('Alt+U')).toBeInTheDocument();
        expect(screen.queryByText('Alt+-')).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: /^File/ }));
        expect(screen.queryByText(/Ctrl\+[NO]$/)).not.toBeInTheDocument();
    });

    it('offers nothing that would do nothing', () => {
        useHistoryStore.getState().clear();
        useGraphStore.setState({ selectedNodeIds: new Set() });
        render(<AppMenuBar />);
        const off = (name: RegExp) => screen.getByRole('menuitem', { name }).getAttribute('aria-disabled') === 'true';

        fireEvent.click(screen.getByRole('button', { name: /^File/ }));
        expect(off(/^Export Song/)).toBe(true);
        fireEvent.click(screen.getByRole('button', { name: /^Edit/ }));
        expect([off(/^Undo/), off(/^Redo/), off(/^Delete Selected/)]).toEqual([true, true, true]);
        act(() => {
            useGraphStore.setState({ selectedNodeIds: new Set(['a']) });
            useHistoryStore.getState().record([], [], 'Tag');
        });
        expect(off(/^Delete Selected/)).toBe(false);
        act(() => useGraphStore.setState({ selectedNodeIds: new Set() }));
    });

    it('keeps the looper hold reachable now that Space plays the song', () => {
        render(<AppMenuBar />);

        fireEvent.click(screen.getByRole('button', { name: /^View/ }));
        expect(screen.getByText('Pause loopers')).toBeInTheDocument();
    });
});
