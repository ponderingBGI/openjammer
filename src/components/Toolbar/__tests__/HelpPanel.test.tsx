/**
 * Explain mode: the "?" panel is one fixed place that explains whatever is
 * under the pointer, from the same entries the hover bubbles show.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hint, HintLayer, Modal, getHintState, resetHints } from '@openjammer/oj-ui';
import { HelpPanel } from '../HelpPanel';
import { HINTS } from '../../../hints';

function stage() {
    return render(
        <>
            <Hint {...HINTS.undo}>
                <button type="button">Back</button>
            </Hint>
            <HelpPanel />
            <HintLayer />
        </>,
    );
}

describe('explain mode', () => {
    beforeEach(() => {
        resetHints();
        localStorage.removeItem('openjammer:help-dismissed');
    });
    afterEach(() => {
        resetHints();
        localStorage.removeItem('openjammer:help-dismissed');
    });

    it('opens when the "?" at the top asks, turns explain mode on, and explains what is pointed at in the panel, not a bubble', () => {
        localStorage.setItem('openjammer:help-dismissed', 'true');
        stage();
        expect(getHintState().explain).toBe(false);
        expect(document.querySelector('.oj-help')).toBeNull();
        act(() => { window.dispatchEvent(new CustomEvent('openjammer:toggle-help')); });
        expect(getHintState().explain).toBe(true);
        const panel = screen.getByRole('complementary', { name: 'Explain' });
        expect(panel.textContent).toContain('Point at anything.');

        fireEvent.pointerEnter(screen.getByRole('button', { name: 'Back' }), { pointerType: 'mouse' });
        expect(screen.getByRole('heading', { name: 'Undo' })).toBeTruthy();
        expect(panel.textContent).toContain(HINTS.undo.explain);
        expect(panel.textContent).toContain('Ctrl+Z');
        expect(document.querySelector('.oj-hint')).toBeNull();

        // Only that control's words: the general list of keys is not there.
        expect(screen.queryByRole('list', { name: 'Keys' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Shortcuts' })).toBeNull();

        fireEvent.pointerLeave(screen.getByRole('button', { name: 'Back' }));
        expect(panel.textContent).toContain('Point at anything.');
        // Pointing at nothing, the keys are one folded row away.
        const fold = screen.getByRole('button', { name: 'Shortcuts' });
        expect(fold.getAttribute('aria-expanded')).toBe('false');
        expect(screen.queryByRole('list', { name: 'Keys' })).toBeNull();
        fireEvent.click(fold);
        expect(screen.getByRole('list', { name: 'Keys' }).textContent).toContain('Undo');
    });

    it('closing it turns explain mode off, so hover bubbles come back', () => {
        localStorage.removeItem('openjammer:help-dismissed');
        render(<HelpPanel />);
        act(() => { window.dispatchEvent(new Event('openjammer:toggle-help')); });
        const open = getHintState().explain;
        act(() => { window.dispatchEvent(new Event('openjammer:toggle-help')); });
        expect(getHintState().explain).toBe(!open);
    });

    it('keeps the unassigned-mode warning on screen, in one line', async () => {
        const { useAudioStore } = await import('../../../store/audioStore');
        const before = useAudioStore.getState();
        useAudioStore.setState({ currentMode: 3, isModeUnassigned: true });
        localStorage.removeItem('openjammer:help-dismissed');
        render(<HelpPanel />);
        act(() => { window.dispatchEvent(new Event('openjammer:toggle-help')); });
        if (!getHintState().explain) act(() => { window.dispatchEvent(new Event('openjammer:toggle-help')); });
        expect(screen.getByText('Nothing on 3: add a Keyboard node, or press 1.')).toBeTruthy();
        useAudioStore.setState(before, true);
    });

    it('rises over an open dialog, so the words stay readable above its scrim', () => {
        localStorage.setItem('openjammer:help-dismissed', 'false');
        const view = render(<HelpPanel />);
        if (!getHintState().explain) act(() => { window.dispatchEvent(new Event('openjammer:toggle-help')); });
        const panel = screen.getByRole('complementary', { name: 'Explain' });
        expect(panel.classList.contains('is-over-modal')).toBe(false);

        view.rerender(
            <>
                <HelpPanel />
                <Modal open onClose={() => undefined} ariaLabel="Settings">
                    <Hint {...HINTS.transportClick}>
                        <button type="button">Density</button>
                    </Hint>
                </Modal>
            </>,
        );
        expect(screen.getByRole('complementary', { name: 'Explain' }).classList.contains('is-over-modal')).toBe(true);
        // Pointing at a control in the dialog explains it in the panel.
        fireEvent.pointerEnter(screen.getByRole('button', { name: 'Density' }), { pointerType: 'mouse' });
        expect(screen.getByRole('complementary', { name: 'Explain' }).textContent).toContain(HINTS.transportClick.explain);

        view.rerender(<HelpPanel />);
        expect(screen.getByRole('complementary', { name: 'Explain' }).classList.contains('is-over-modal')).toBe(false);

        // Above the dialog's scrim (--z-modal), under toasts.
        const css = readFileSync(join(__dirname, '../HelpPanel.css'), 'utf8');
        expect(css).toMatch(/\.oj-help\.is-over-modal\s*\{[^}]*z-index:\s*calc\(var\(--z-modal\) \+ 1\)/);
    });
});
