import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hint } from './Hint';
import { HintLayer } from './HintLayer';
import { HINT_DELAY_MS, getHintState, resetHints, setExplainMode } from './hintStore';
import { Button } from '../Button/Button';
import { IconButton } from '../IconButton/IconButton';
import { Chip } from '../Chip/Chip';
import { Toggle } from '../Toggle/Toggle';

const entry = { hint: 'Undo', keys: 'Ctrl+Z', explain: 'Takes back the last change.' };

function setup() {
    return render(
        <>
            <Hint {...entry}>
                <button type="button">Back</button>
            </Hint>
            <HintLayer />
        </>,
    );
}

const bubble = () => document.querySelector('.oj-hint');

describe('Hint', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        resetHints();
    });
    afterEach(() => {
        vi.useRealTimers();
        resetHints();
    });

    it('shows the short hint and its keys after a rest on hover, and hides on leave', () => {
        setup();
        const button = screen.getByRole('button', { name: 'Back' });
        fireEvent.pointerEnter(button, { pointerType: 'mouse' });
        expect(bubble()).toBeNull();
        act(() => { vi.advanceTimersByTime(HINT_DELAY_MS); });
        expect(bubble()?.textContent).toBe('UndoCtrl+Z');
        expect(bubble()?.getAttribute('role')).toBe('tooltip');
        fireEvent.pointerLeave(button);
        expect(bubble()).toBeNull();
    });

    it('shows a shortcut as it is pressed at the moment', () => {
        render(<><Hint {...entry}><button type="button">Back</button></Hint><HintLayer keysNow={(keys) => `Shift+${keys}`} /></>);
        fireEvent.pointerEnter(screen.getByRole('button'), { pointerType: 'mouse' });
        act(() => { vi.advanceTimersByTime(HINT_DELAY_MS); });
        expect(bubble()?.querySelector('.oj-hint__keys')?.textContent).toBe('Shift+Ctrl+Z');
    });

    it('goes with a control that is taken away under the pointer', () => {
        const { rerender } = setup();
        fireEvent.pointerEnter(screen.getByRole('button'), { pointerType: 'mouse' });
        act(() => { vi.advanceTimersByTime(HINT_DELAY_MS); });
        expect(bubble()).not.toBeNull();
        rerender(<HintLayer />);
        expect(getHintState().target).toBeNull();
        expect(bubble()).toBeNull();
    });

    it('does not show for a touch, which has no hover', () => {
        setup();
        fireEvent.pointerEnter(screen.getByRole('button'), { pointerType: 'touch' });
        act(() => { vi.advanceTimersByTime(HINT_DELAY_MS * 2); });
        expect(bubble()).toBeNull();
    });

    it('shows at once on keyboard focus and hides on blur', () => {
        setup();
        const button = screen.getByRole('button');
        act(() => button.focus());
        expect(bubble()?.textContent).toContain('Undo');
        act(() => button.blur());
        expect(bubble()).toBeNull();
    });

    it('shows nothing on focus that follows a press', () => {
        setup();
        const button = screen.getByRole('button');
        fireEvent.pointerDown(button);
        act(() => button.focus());
        expect(bubble()).toBeNull();
        fireEvent.keyDown(document, { key: 'Tab' });
        act(() => button.blur());
        act(() => button.focus());
        expect(bubble()).not.toBeNull();
    });

    it('hides on Escape without moving focus', () => {
        setup();
        const button = screen.getByRole('button');
        act(() => button.focus());
        expect(bubble()).not.toBeNull();
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(bubble()).toBeNull();
        expect(document.activeElement).toBe(button);
    });

    it('goes off to the side its control names', () => {
        render(
            <>
                <Hint hint="Left">
                    <button data-hint-side="left">a</button>
                </Hint>
                <HintLayer />
            </>,
        );
        const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            return this.tagName === 'BUTTON' ? box(300, 200, 40, 40) : box(0, 0, 80, 30);
        });
        act(() => screen.getByRole('button').focus());
        const bubble = document.querySelector<HTMLElement>('.oj-hint')!;
        expect([bubble.style.left, bubble.style.top]).toEqual(['214px', '205px']);
        vi.restoreAllMocks();
    });

    it('is the accessible description: the fuller words and the keys', () => {
        setup();
        expect(screen.getByRole('button', { name: 'Back' })).toHaveAccessibleDescription(
            'Takes back the last change. Ctrl+Z',
        );
    });

    it('in explain mode, sends the words to the explain panel and keeps the bubble away', () => {
        setup();
        const button = screen.getByRole('button');
        act(() => setExplainMode(true));
        fireEvent.pointerEnter(button, { pointerType: 'mouse' });
        act(() => { vi.advanceTimersByTime(HINT_DELAY_MS * 2); });
        expect(bubble()).toBeNull();
        expect(getHintState().target?.explain).toBe('Takes back the last change.');
        expect(getHintState().target?.element).toBe(button);
        fireEvent.pointerLeave(button);
        expect(getHintState().target).toBeNull();
        act(() => setExplainMode(false));
        fireEvent.pointerEnter(button, { pointerType: 'mouse' });
        act(() => { vi.advanceTimersByTime(HINT_DELAY_MS); });
        expect(bubble()?.textContent).toContain('Undo');
    });

    it('keeps the control’s own handlers', () => {
        const onFocus = vi.fn();
        const onPointerEnter = vi.fn();
        render(
            <Hint hint="Go">
                <button type="button" onFocus={onFocus} onPointerEnter={onPointerEnter}>
                    Go
                </button>
            </Hint>,
        );
        const button = screen.getByRole('button');
        act(() => button.focus());
        fireEvent.pointerEnter(button, { pointerType: 'mouse' });
        expect(onFocus).toHaveBeenCalledOnce();
        expect(onPointerEnter).toHaveBeenCalledOnce();
    });

    it('does not describe a control with its own name a second time', () => {
        render(<IconButton label="Settings" icon="S" />);
        expect(screen.getByRole('button', { name: 'Settings' }).getAttribute('aria-describedby')).toBeNull();
    });
});

describe('the hint replaces the browser tooltip in oj-ui controls', () => {
    beforeEach(() => resetHints());

    it('Button takes `title` as its hint and sets no native title', () => {
        render(<Button title="Save the song">Save</Button>);
        const button = screen.getByRole('button', { name: 'Save' });
        expect(button.hasAttribute('title')).toBe(false);
        expect(button).toHaveAccessibleDescription('Save the song');
    });

    it('IconButton hints its label by default, with the keys', () => {
        render(
            <>
                <IconButton label="Redo" keys="Ctrl+Shift+Z" icon="R" />
                <HintLayer />
            </>,
        );
        const button = screen.getByRole('button', { name: 'Redo' });
        act(() => button.focus());
        expect(bubble()?.textContent).toBe('RedoCtrl+Shift+Z');
        expect(button.hasAttribute('title')).toBe(false);
    });

    it('Chip takes `title` as its hint', () => {
        render(<Chip title="Offline: everything still works">Offline</Chip>);
        const chip = screen.getByText('Offline').closest('.oj-chip')!;
        expect(chip.hasAttribute('title')).toBe(false);
        expect(chip.getAttribute('aria-describedby')).toBeTruthy();
    });

    it('Toggle describes its switch with the hint', () => {
        render(<Toggle checked={false} onChange={() => {}} label="Hold" hint={{ hint: 'Hold', explain: 'Waits for you.' }} />);
        expect(screen.getByRole('checkbox', { name: /Hold/ })).toHaveAccessibleDescription('Waits for you.');
    });
});
