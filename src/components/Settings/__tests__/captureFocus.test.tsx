/**
 * Where the keyboard is while a shortcut is given other keys: on the capture
 * box for the whole gesture, and back on the keycap once it is over. It was on
 * `<body>` once, with no focus ring, during the one gesture that is entirely
 * about the keyboard.
 */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KeybindingsPanel } from '../KeybindingsPanel';
import { useKeybindingsStore } from '../../../store/keybindingsStore';

beforeEach(() => {
    cleanup();
    useKeybindingsStore.setState({ customBindings: {} });
});

afterEach(cleanup);

/** The panel with one shortcut looked for: without words there are no rows. */
function open() {
    render(<KeybindingsPanel />);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search shortcuts' }), { target: { value: 'Delete Selected' } });
}

function deleteRow(): HTMLElement {
    return screen.getByText('Delete Selected').closest('.keybindings-row') as HTMLElement;
}

function deleteKeycap(): HTMLElement {
    return within(deleteRow()).getByRole('button', {
        name: 'Change the shortcut for Delete Selected',
    });
}

/** Start a capture on Delete Selected, then release `combo`. */
function capture(combo: { key: string; ctrlKey?: boolean }) {
    fireEvent.keyDown(document, combo);
    fireEvent.keyUp(document, { key: combo.key });
}

describe('W6-CLEAN — the capture box holds the keyboard, not <body>', () => {
    it('moves focus onto the capture box for the whole gesture', () => {
        open();

        fireEvent.click(deleteKeycap());

        const box = within(deleteRow()).getByRole('status');
        expect(box).toHaveTextContent('Press keys...');
        expect(document.activeElement).toBe(box);
        expect(document.activeElement).not.toBe(document.body);

        // Still focused while a combo is being held.
        fireEvent.keyDown(document, { key: 'F9' });
        expect(document.activeElement).toBe(box);
    });

    it('hands focus back to the keycap it came from when the capture lands', () => {
        open();
        fireEvent.click(deleteKeycap());

        capture({ key: 'F9' });

        expect(document.activeElement).toBe(deleteKeycap());
    });

    it('hands focus back to the keycap when Escape cancels', () => {
        open();
        fireEvent.click(deleteKeycap());

        fireEvent.keyDown(document, { key: 'Escape' });

        expect(document.activeElement).toBe(deleteKeycap());
    });
});
