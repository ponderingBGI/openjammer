import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { HandMarks } from '../HandMarks';
import { useEditingContextStore } from '../../../store/editingContextStore';

const context = () => useEditingContextStore.getState();

describe('what the hand would do differently now', () => {
    afterEach(() => {
        cleanup();
        context().setViewport('arrangement', { tool: 'select' });
        context().setEditMode('slide');
        context().setGridUnit('adaptive');
        useEditingContextStore.setState({ snapMode: 'magnetic' });
    });

    it('is nothing while all is as it always is', () => {
        render(<HandMarks />);
        expect(screen.queryAllByRole('button')).toEqual([]);
    });

    it('stands there while it is so, and a press puts each back', () => {
        context().setViewport('arrangement', { tool: 'knife' });
        context().setEditMode('ripple');
        context().setGridUnit('1/8');
        context().toggleSnap();
        render(<HandMarks />);
        expect(screen.getAllByRole('button').map((button) => button.dataset.mark)).toEqual(['tool', 'ripple', 'snap', 'grid']);
        expect(screen.getByRole('button', { name: /^Cut/ })).toBeTruthy();
        expect(screen.getByRole('button', { name: /^Grid: 1\/8/ }).textContent).toBe('1/8');
        for (const button of screen.getAllByRole('button')) fireEvent.click(button);
        expect(screen.queryAllByRole('button')).toEqual([]);
        expect(context().viewports.arrangement.tool).toBe('select');
        expect(context().editMode).toBe('slide');
        expect(context().snapMode).toBe('magnetic');
        expect(context().gridUnit).toBe('adaptive');
    });

    it('leaves the tool and ripple to the timeline on the piano roll, which has its own', () => {
        context().setViewport('arrangement', { tool: 'erase' });
        context().setEditMode('ripple');
        context().toggleSnap();
        render(<HandMarks hands={false} />);
        expect(screen.getAllByRole('button').map((button) => button.dataset.mark)).toEqual(['snap']);
    });
});
