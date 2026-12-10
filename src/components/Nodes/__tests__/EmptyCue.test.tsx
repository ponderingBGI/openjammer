import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { getHintState } from '@openjammer/oj-ui';
import { EmptyCue } from '../EmptyCue';
import { RowLabel } from '../../Settings/RowLabel';
import { HINTS } from '../../../hints';

describe('words moved into hints stay reachable', () => {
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
});
