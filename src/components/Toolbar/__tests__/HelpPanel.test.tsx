/**
 * Explain mode: the "?" panel is one fixed place that explains whatever is
 * under the pointer, from the same entries the hover bubbles show.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hint, HintLayer, getHintState, resetHints } from '@openjammer/oj-ui';
import { HelpPanel } from '../HelpPanel';
import { useSettingsPanel } from '../../Settings/settingsOpen';
import { HINTS } from '../../../hints';
import { resolveKeydown } from '../../../keymap/arbiter';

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
    it('opens and closes by its key, on any keyboard', () => {
        stage();
        const press = () => act(() => void resolveKeydown(new KeyboardEvent('keydown', { key: '?', code: 'Minus', shiftKey: true })));
        press();
        expect(getHintState().explain).toBe(true);
        press();
        expect(getHintState().explain).toBe(false);
    });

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

        // Only that control's words.
        expect(screen.queryByRole('button', { name: 'Shortcuts' })).toBeNull();

        fireEvent.pointerLeave(screen.getByRole('button', { name: 'Back' }));
        expect(panel.textContent).toContain('Point at anything.');
        // Pointing at nothing, the keyboard with every shortcut on it is one press away.
        fireEvent.click(screen.getByRole('button', { name: 'Shortcuts' }));
        expect(useSettingsPanel.getState()).toMatchObject({ open: true, asked: { part: 'keybindings' } });
        useSettingsPanel.getState().close();
    });

    it('names what the hand shows where the thing under the pointer has no words of its own', async () => {
        render(<><HelpPanel /><div data-canvas-node-root="synth"><div className="oj-node">Synth</div></div></>);
        act(() => { window.dispatchEvent(new CustomEvent('openjammer:toggle-help')); });
        const card = document.querySelector('.oj-node')!;
        document.elementFromPoint = () => card;
        await vi.waitFor(() => {
            act(() => { fireEvent.pointerMove(card, { clientX: 20, clientY: 20, pointerType: 'mouse' }); });
            expect(document.querySelector('.oj-shown__play')).toBeTruthy();
        });
        const panel = screen.getByRole('complementary', { name: 'Explain' });
        expect(panel.querySelector('.oj-help__title')!.textContent).toBe(HINTS.shownInside.hint);
        expect(panel.querySelector('kbd')!.textContent).toBe('E');
        // The person's own hand: the other one steps back.
        act(() => { fireEvent.pointerDown(card); });
        expect(document.querySelector('.oj-shown')).toBeNull();
        expect(panel.textContent).toContain('Point at anything.');
    });

    it('closing it turns explain mode off, so hover bubbles come back', () => {
        localStorage.removeItem('openjammer:help-dismissed');
        render(<HelpPanel />);
        act(() => { window.dispatchEvent(new Event('openjammer:toggle-help')); });
        const open = getHintState().explain;
        act(() => { window.dispatchEvent(new Event('openjammer:toggle-help')); });
        expect(getHintState().explain).toBe(!open);
    });
});
