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
        it('is a keyboard, a field and every shortcut there is, by where it is at hand', () => {
            render(<KeybindingsPanel />);
            expect(screen.getByRole('group', { name: 'Keyboard' })).toBeInTheDocument();
            expect(document.querySelectorAll('.keybindings-row')).toHaveLength(keybindingActions.length);
            expect(screen.getAllByRole('heading').map(({ textContent }) => textContent)).toEqual(['Everywhere', 'Canvas', 'Timeline', 'Inside a clip']);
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

    describe('keys that are another\'s already', () => {
        const keys = (id: string) => useKeybindingsStore.getState().getBinding(id);
        const giveDelete = (init: { key: string; ctrlKey?: boolean }) => {
            fireEvent.click(deleteShortcutButton());
            fireEvent.keyDown(document, init);
            fireEvent.keyUp(document, { key: init.key });
        };

        it('are given at once, and the other gets the ones that became free', () => {
            found();
            giveDelete({ key: 'z', ctrlKey: true });
            expect(screen.queryByRole('alertdialog')).toBeNull();
            expect(keys('edit.delete')).toEqual({ key: 'z', ctrl: true });
            expect(keys('edit.undo')).toEqual({ key: 'Delete' });
        });

        it('are taken back with Ctrl+Z, one change after the other, and then Ctrl+Z is the song\'s again', () => {
            found();
            const song = vi.fn();
            window.addEventListener('keydown', song);
            giveDelete({ key: 'End' });
            giveDelete({ key: 'Home' });
            song.mockClear();
            const undo = () => fireEvent.keyDown(deleteShortcutButton(), { key: 'z', ctrlKey: true });
            undo();
            expect(keys('edit.delete')).toEqual({ key: 'End' });
            undo();
            expect(useKeybindingsStore.getState().customBindings).toEqual({});
            expect(song).not.toHaveBeenCalled();
            undo();
            expect(song).toHaveBeenCalledOnce();
            window.removeEventListener('keydown', song);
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

        it('resets them all without a question, and Ctrl+Z brings them back', () => {
            const mine = { 'edit.delete': { key: 'x' }, 'edit.undo': { key: 'y' } };
            useKeybindingsStore.setState({ customBindings: mine });
            const nativeConfirm = vi.spyOn(window, 'confirm');
            render(<KeybindingsPanel />);
            fireEvent.click(screen.getByText('Reset shortcuts'));
            expect(useKeybindingsStore.getState().customBindings).toEqual({});
            expect(nativeConfirm).not.toHaveBeenCalled();
            expect(screen.queryByRole('alertdialog')).toBeNull();
            // The button is gone with them, and the keyboard is still here.
            expect(document.querySelector('.keybindings-panel')).toHaveFocus();
            fireEvent.keyDown(document.activeElement!, { key: 'z', ctrlKey: true });
            expect(useKeybindingsStore.getState().customBindings).toEqual(mine);
            vi.restoreAllMocks();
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

        it('shows only the shortcuts of a key that is pressed on it, and all again', () => {
            render(<KeybindingsPanel />);
            fireEvent.click(key(/^Del: /));
            expect(screen.getByText('Delete Selected')).toBeInTheDocument();
            expect(screen.queryByText('Undo')).toBeNull();
            fireEvent.click(key(/^Del: /));
            expect(screen.getByText('Undo')).toBeInTheDocument();
        });

        it('has the key of the shortcut under the pointer down, with what is held for it', () => {
            render(<KeybindingsPanel />);
            const row = screen.getByText('Undo').closest('.keybindings-entry')!;
            fireEvent.pointerEnter(row);
            expect(key(/^Ctrl\+Z: Undo/)).toHaveClass('is-picked');
            fireEvent.pointerLeave(row);
            expect(screen.queryByRole('button', { name: /^Ctrl\+Z: Undo/ })).toBeNull();
        });

        it('stands up only where something that was looked for is', () => {
            render(<KeybindingsPanel />);
            look('Delete Selected');
            expect(key(/^Del: /)).not.toHaveClass('is-beside');
            expect(key(/^Tab: /)).toHaveClass('is-beside');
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
            expect(screen.getByText('Delete Selected')).toBeInTheDocument();
            expect(key(/^End: .*Delete Selected/)).toHaveClass('is-picked', 'is-own');
        });

        describe('what a key does', () => {
            const keys = (id: string) => useKeybindingsStore.getState().getBinding(id);
            const at = (element: Element | null) => { document.elementFromPoint = () => element; };
            const pull = (from: HTMLElement, to: Element | null) => {
                fireEvent.pointerDown(from, { button: 0, clientX: 10, clientY: 10 });
                at(to);
                fireEvent.pointerMove(window, { clientX: 40, clientY: 40 });
            };

            it('goes with the hand to another key, and what is there comes back in its place', () => {
                render(<KeybindingsPanel />);
                pull(key(/^Del: /), key(/^Tab: /));
                expect(document.querySelector('.keyboard-picture__flying')).toHaveTextContent('Delete Selected');
                expect(key(/^Tab: /)).toHaveClass('is-under');
                const there = keybindingActions.filter(({ defaultBinding }) => defaultBinding?.key === 'Tab' && !defaultBinding.shift)[0]!;
                fireEvent.pointerUp(window);
                expect(keys('edit.delete')).toEqual({ key: 'Tab' });
                expect(keys(there.id)).toEqual({ key: 'Delete' });
                expect(document.querySelector('.keyboard-picture__flying')).toBeNull();
                // It was no press: the list is still of all.
                expect(screen.getByText('Undo')).toBeInTheDocument();
            });

            it('goes to keys that are held when it is let go', () => {
                render(<KeybindingsPanel />);
                const end = document.querySelector('[data-key="End"]');
                pull(key(/^Del: /), end);
                fireEvent.keyDown(window, { key: 'Control', code: 'ControlLeft', ctrlKey: true });
                fireEvent.pointerUp(window);
                expect(keys('edit.delete')).toEqual({ key: 'End', ctrl: true });
            });

            it('stays where it was beside the keyboard, on Escape, and when Escape is pressed', () => {
                render(<KeybindingsPanel />);
                pull(key(/^Del: /), document.body);
                fireEvent.pointerUp(window);
                pull(key(/^Del: /), document.querySelector('[data-key="Escape"]'));
                fireEvent.pointerUp(window);
                pull(key(/^Del: /), document.querySelector('[data-key="End"]'));
                fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });
                fireEvent.pointerUp(window);
                expect(useKeybindingsStore.getState().customBindings).toEqual({});
                expect(document.querySelector('.keyboard-picture__flying')).toBeNull();
            });
        });
    });
});
