/**
 * KeybindingsPanel Component Tests
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { KeybindingsPanel } from '../KeybindingsPanel';
import { useKeybindingsStore, keybindingActions } from '../../../store/keybindingsStore';

const look = (words: string) => fireEvent.change(screen.getByRole('searchbox', { name: 'Search shortcuts' }), { target: { value: words } });

/** The panel as it is once a shortcut was looked for. */
function found(words = 'Delete Selected') {
    render(<KeybindingsPanel />);
    look(words);
}

function deleteRow(): HTMLElement {
    const row = screen.getByText('Delete Selected').closest('.keybindings-row');
    if (!row) throw new Error('Delete Selected row not found');
    return row as HTMLElement;
}

/**
 * The keycap control. Its accessible name describes the ACTION rather than the
 * current key ("Change the shortcut for Delete Selected"), because a button
 * announced only as "Del" tells a screen-reader user nothing about what it does.
 */
function deleteShortcutButton(): HTMLElement {
    return within(deleteRow()).getByRole('button', {
        name: 'Change the shortcut for Delete Selected',
    });
}

describe('KeybindingsPanel', () => {
    beforeEach(() => {
        cleanup();
        // Reset keybindings store
        useKeybindingsStore.setState({ customBindings: {} });
    });

    describe('rendering', () => {
        it('is a keyboard and a field at first, with no list', () => {
            render(<KeybindingsPanel />);
            expect(screen.getByRole('group', { name: 'Keyboard' })).toBeInTheDocument();
            expect(document.querySelectorAll('.keybindings-row')).toHaveLength(0);
            expect(screen.queryByRole('button', { name: 'Reset shortcuts' })).toBeNull();
        });

        it('finds every shortcut there is by its name', () => {
            render(<KeybindingsPanel />);
            // One of each place, and one without a key.
            for (const action of keybindingActions.filter((_, at) => at % 12 === 0)) {
                look(action.label);
                expect(screen.getAllByText(action.label).length).toBeGreaterThan(0);
            }
        });

        it('should show default shortcuts as a keycap', () => {
            found();

            // "Delete Selected" shows its default key on a Kbd cap.
            const row = deleteRow();
            expect(row).toContainElement(deleteShortcutButton());
            expect(within(row).getByText('Del').tagName).toBe('KBD');
        });

        it('offers to reset them once one was changed', () => {
            useKeybindingsStore.getState().setBinding('edit.delete', { key: 'x' });
            render(<KeybindingsPanel />);
            expect(screen.getByRole('button', { name: 'Reset shortcuts' })).toBeEnabled();
        });
    });

    describe('editing mode', () => {
        it('should enter editing mode when clicking a shortcut', () => {
            found();

            // Find and click the Delete shortcut button
            const deleteButton = deleteShortcutButton();
            fireEvent.click(deleteButton);

            // Should show "Press keys..." text
            expect(screen.getByText('Press keys...')).toBeInTheDocument();
        });

        it('should exit editing mode when pressing Escape', () => {
            found();

            // Enter editing mode
            const deleteButton = deleteShortcutButton();
            fireEvent.click(deleteButton);
            expect(screen.getByText('Press keys...')).toBeInTheDocument();

            // Press Escape
            fireEvent.keyDown(document, { key: 'Escape' });

            // Should exit editing mode
            expect(screen.queryByText('Press keys...')).not.toBeInTheDocument();
        });

        it('should capture key combo when pressing keys', () => {
            found();

            // Enter editing mode
            const deleteButton = deleteShortcutButton();
            fireEvent.click(deleteButton);

            // Press Ctrl+X
            fireEvent.keyDown(document, { key: 'x', ctrlKey: true });

            // Should show the captured combo
            expect(screen.getAllByText('Ctrl+X')).not.toHaveLength(0);
        });

        it('should ignore modifier-only key presses', () => {
            found();

            // Enter editing mode
            const deleteButton = deleteShortcutButton();
            fireEvent.click(deleteButton);

            // Press only Control
            fireEvent.keyDown(document, { key: 'Control' });

            // Should still show "Press keys..."
            expect(screen.getByText('Press keys...')).toBeInTheDocument();
        });
    });

    describe('saving bindings', () => {
        it('should save binding on key up after capturing combo', () => {
            found();

            // Enter editing mode
            const deleteButton = deleteShortcutButton();
            fireEvent.click(deleteButton);

            // Press and release a key
            fireEvent.keyDown(document, { key: 'F10' });
            fireEvent.keyUp(document, { key: 'F10' });

            // Binding should be saved
            const binding = useKeybindingsStore.getState().getBinding('edit.delete');
            expect(binding?.key).toBe('F10');
        });

        it('should show reset button after customizing a binding', () => {
            found();

            // Customize a binding
            const deleteButton = deleteShortcutButton();
            fireEvent.click(deleteButton);
            fireEvent.keyDown(document, { key: 'F10' });
            fireEvent.keyUp(document, { key: 'F10' });

            // Should show reset button (↺)
            const resetButton = screen.getByRole('button', { description: 'Reset to default' });
            expect(resetButton).toBeInTheDocument();
        });
    });

    describe('conflict handling', () => {
        it('should show conflict dialog when assigning duplicate shortcut', () => {
            found();

            // Try to assign Ctrl+Z (already used by undo) to Delete
            const deleteButton = deleteShortcutButton();
            fireEvent.click(deleteButton);
            fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
            fireEvent.keyUp(document, { key: 'z' });

            // Should show conflict dialog
            expect(screen.getByText('Shortcut Conflict')).toBeInTheDocument();
            // Check for Undo in the conflict list specifically
            const conflictList = screen.getByRole('list');
            expect(conflictList).toHaveTextContent('Undo');
        });

        it('should close conflict dialog on cancel', () => {
            found();

            // Create a conflict
            const deleteButton = deleteShortcutButton();
            fireEvent.click(deleteButton);
            fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
            fireEvent.keyUp(document, { key: 'z' });

            // Click cancel
            fireEvent.click(screen.getByText('Cancel'));

            // Dialog should close, original binding unchanged
            expect(screen.queryByText('Shortcut Conflict')).not.toBeInTheDocument();
            const binding = useKeybindingsStore.getState().getBinding('edit.delete');
            expect(binding?.key).toBe('Delete'); // Still default
        });

        it('should resolve conflict and save on confirm', () => {
            found();

            // Create a conflict
            const deleteButton = deleteShortcutButton();
            fireEvent.click(deleteButton);
            fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
            fireEvent.keyUp(document, { key: 'z' });

            // Click replace
            fireEvent.click(screen.getByText('Replace'));

            // Dialog should close
            expect(screen.queryByText('Shortcut Conflict')).not.toBeInTheDocument();

            // Delete should now have Ctrl+Z
            const deleteBinding = useKeybindingsStore.getState().getBinding('edit.delete');
            expect(deleteBinding?.key).toBe('z');
            expect(deleteBinding?.ctrl).toBe(true);

            // Undo should be unbound
            const undoBinding = useKeybindingsStore.getState().getBinding('edit.undo');
            expect(undoBinding).toBeUndefined();
        });
    });

    describe('reset functionality', () => {
        it('should reset individual binding to default', () => {
            // Set a custom binding first
            useKeybindingsStore.getState().setBinding('edit.delete', { key: 'x' });
            found();

            // Click reset button
            const resetButton = screen.getByRole('button', { description: 'Reset to default' });
            fireEvent.click(resetButton);

            // Should be back to default
            const binding = useKeybindingsStore.getState().getBinding('edit.delete');
            expect(binding?.key).toBe('Delete');
        });

        it('asks in the panel, never with a native confirm()', () => {
            useKeybindingsStore.getState().setBinding('edit.delete', { key: 'x' });
            const nativeConfirm = vi.spyOn(window, 'confirm');

            render(<KeybindingsPanel />);
            fireEvent.click(screen.getByText('Reset shortcuts'));

            // A native dialog steals focus from a live instrument and cannot be
            // themed or dismissed like the rest of the app. It must not be used.
            expect(nativeConfirm).not.toHaveBeenCalled();
            expect(
                screen.getByRole('alertdialog', { name: 'Reset every shortcut' }),
            ).toBeInTheDocument();

            vi.restoreAllMocks();
        });

        it('should reset all bindings when confirmed in the panel', () => {
            useKeybindingsStore.getState().setBinding('edit.delete', { key: 'x' });
            useKeybindingsStore.getState().setBinding('edit.undo', { key: 'y' });

            render(<KeybindingsPanel />);

            fireEvent.click(screen.getByText('Reset shortcuts'));
            fireEvent.click(screen.getByRole('button', { name: 'Reset all' }));

            expect(useKeybindingsStore.getState().customBindings).toEqual({});
            expect(screen.queryByRole('alertdialog')).toBeNull();
        });

        it('should not reset when the in-panel confirm is declined', () => {
            useKeybindingsStore.getState().setBinding('edit.delete', { key: 'x' });

            render(<KeybindingsPanel />);

            fireEvent.click(screen.getByText('Reset shortcuts'));
            fireEvent.click(screen.getByRole('button', { name: 'Keep mine' }));

            expect(useKeybindingsStore.getState().customBindings['edit.delete']).toBeDefined();
            expect(screen.queryByRole('alertdialog')).toBeNull();
        });
    });

    describe('finding a shortcut', () => {
        it('filters by search text across labels and keys', () => {
            render(<KeybindingsPanel />);

            fireEvent.change(screen.getByRole('searchbox', { name: 'Search shortcuts' }), {
                target: { value: 'quantize' },
            });

            expect(screen.getByText('Quantize Notes')).toBeInTheDocument();
            expect(screen.queryByText('Delete Selected')).toBeNull();
        });

        it('says where each is at hand', () => {
            found('loop');
            expect(screen.getByRole('heading', { name: 'Timeline' })).toBeInTheDocument();
        });

        it('says so honestly when nothing matches', () => {
            render(<KeybindingsPanel />);

            fireEvent.change(screen.getByRole('searchbox', { name: 'Search shortcuts' }), {
                target: { value: 'zzzzzz' },
            });

            expect(screen.getByText('Nothing by that name')).toBeInTheDocument();
        });
    });

    describe('the drawn keyboard', () => {
        const key = (name: string | RegExp) => screen.getByRole('button', { name });

        it('says in the field what the key under the pointer does', () => {
            render(<KeybindingsPanel />);
            const field = screen.getByRole('searchbox', { name: 'Search shortcuts' });
            fireEvent.pointerEnter(key(/^Del: /));
            expect(field).toHaveAttribute('placeholder', expect.stringContaining('Delete Selected'));
            fireEvent.pointerLeave(screen.getByRole('group', { name: 'Keyboard' }));
            expect(field).toHaveAttribute('placeholder', 'Find a shortcut');
        });

        it('shows the shortcuts of a key that is pressed on it, and puts them away again', () => {
            render(<KeybindingsPanel />);
            fireEvent.click(key(/^Del: /));
            expect(screen.getByText('Delete Selected')).toBeInTheDocument();
            fireEvent.click(key(/^Del: /));
            expect(screen.queryByText('Delete Selected')).toBeNull();
        });

        it('shows what other keys do while Ctrl is held, on it or on the real one', () => {
            render(<KeybindingsPanel />);
            expect(screen.queryByRole('button', { name: /^Ctrl\+Z: Undo/ })).toBeNull();
            fireEvent.click(screen.getAllByRole('button', { name: 'Hold Ctrl' })[0]!);
            expect(key(/^Ctrl\+Z: Undo/)).toBeEnabled();
            fireEvent.click(screen.getAllByRole('button', { name: 'Hold Ctrl' })[0]!);
            expect(screen.queryByRole('button', { name: /^Ctrl\+Z: Undo/ })).toBeNull();

            fireEvent.keyDown(window, { key: 'Control', code: 'ControlLeft', ctrlKey: true });
            expect(key(/^Ctrl\+Z: Undo/)).toBeEnabled();
            fireEvent.keyUp(window, { key: 'Control', code: 'ControlLeft' });
            expect(screen.queryByRole('button', { name: /^Ctrl\+Z: Undo/ })).toBeNull();
        });

        it('goes along with a shortcut that went to other keys', () => {
            render(<KeybindingsPanel />);
            fireEvent.click(key(/^Del: /));
            fireEvent.click(deleteShortcutButton());
            fireEvent.keyDown(document, { key: 'End' });
            fireEvent.keyUp(document, { key: 'End' });
            if (screen.queryByText('Replace')) fireEvent.click(screen.getByText('Replace'));
            expect(screen.getByText('Delete Selected')).toBeInTheDocument();
            expect(key(/^End: .*Delete Selected/)).toHaveClass('is-picked', 'is-own');
        });
    });
});
