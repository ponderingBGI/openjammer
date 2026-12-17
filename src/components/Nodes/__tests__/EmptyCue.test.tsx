import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { getHintState, resetHints, SegmentedControl } from '@openjammer/oj-ui';
import { EmptyCue } from '../EmptyCue';
import { RowLabel } from '../../Settings/RowLabel';
import { HINTS } from '../../../hints';

/** Focus reached by the keyboard, as Tab does it: a key first, then the focus. */
function tabTo(element: HTMLElement) {
    fireEvent.keyDown(document, { key: 'Tab' });
    element.focus();
}

describe('words moved into hints stay reachable', () => {
    beforeEach(() => resetHints());

    it('an empty card says two words on sight, the sentence on hover and to a screen reader', () => {
        render(<EmptyCue glyph="⤓" words={HINTS.emptyLooper}>Drop audio</EmptyCue>);
        const cue = screen.getByText('Drop audio', { exact: false });
        expect(cue.textContent).toContain(HINTS.emptyLooper.explain);
        expect(cue.querySelector('.sr-only')?.textContent?.trim()).toBe(HINTS.emptyLooper.explain);
        fireEvent.pointerEnter(cue, { pointerType: 'mouse' });
        expect(getHintState().target?.explain).toBe(HINTS.emptyLooper.explain);
    });

    it('a settings row keeps its label on sight and its explanation one hover away', () => {
        render(<RowLabel words={HINTS.setDensity}>How much to show</RowLabel>);
        const label = screen.getByText('How much to show');
        expect(label.className).toContain('is-hinted');
        fireEvent.pointerEnter(label, { pointerType: 'mouse' });
        expect(getHintState().target?.explain).toBe(HINTS.setDensity.explain);
        expect(screen.getByText(HINTS.setDensity.explain!).className).toBe('sr-only');
    });

    it('a settings row says its explanation when the keyboard reaches its control, with no tab stop on the label', () => {
        render(
            <div className="oj-set-row">
                <div className="oj-set-row__text">
                    <RowLabel words={HINTS.setDensity}>How much to show</RowLabel>
                </div>
                <div className="oj-set-row__control">
                    <SegmentedControl
                        aria-label="Interface density"
                        value="some"
                        onChange={() => undefined}
                        options={[{ value: 'first', label: 'First time' }, { value: 'some', label: 'Dabbled' }]}
                    />
                </div>
            </div>,
        );
        const label = screen.getByText('How much to show');
        expect(label.hasAttribute('tabindex')).toBe(false);
        const choice = screen.getByRole('tab', { name: 'Dabbled' });
        tabTo(choice);
        expect(getHintState().target?.element).toBe(choice);
        expect(getHintState().target?.explain).toBe(HINTS.setDensity.explain);
        // Read once: the words are in the row for a screen reader, not described again on the control.
        expect(choice.hasAttribute('aria-describedby')).toBe(false);
        expect(screen.getAllByText(HINTS.setDensity.explain!)).toHaveLength(1);
        choice.blur();
        expect(getHintState().target).toBeNull();
    });

    it('a tab says what it holds when the keyboard reaches it', () => {
        render(
            <SegmentedControl
                aria-label="Settings sections"
                value="a"
                onChange={() => undefined}
                options={[{ value: 'a', label: 'Audio', hint: HINTS.tabAudio }]}
            />,
        );
        const tab = screen.getByRole('tab', { name: 'Audio' });
        tabTo(tab);
        expect(getHintState().target?.element).toBe(tab);
        expect(getHintState().target?.hint).toBe(HINTS.tabAudio.hint);
    });

    it('the sampler cue speaks when the keyboard reaches the load button beside it', () => {
        render(
            <div className="sampler-empty">
                <button type="button">Load audio…</button>
                <EmptyCue glyph="⤓" words={HINTS.emptySampler} withControl>or drop</EmptyCue>
            </div>,
        );
        const load = screen.getByRole('button', { name: 'Load audio…' });
        tabTo(load);
        expect(getHintState().target?.element).toBe(load);
        expect(getHintState().target?.explain).toBe(HINTS.emptySampler.explain);
    });
});
