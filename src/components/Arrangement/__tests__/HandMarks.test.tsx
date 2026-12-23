import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { HandMarks } from '../HandMarks';
import { useArrangementStore } from '../../../store/arrangementStore';
import { useEditingContextStore } from '../../../store/editingContextStore';
import { useTrackLaneViewStore } from '../../../store/trackLaneViewStore';
import { toggleStepEntry } from '../../PianoRoll/actions';

const context = () => useEditingContextStore.getState();

describe('what the hand would do differently now', () => {
    afterEach(() => {
        cleanup();
        context().setViewport('arrangement', { tool: 'select' });
        context().setEditMode('slide');
        context().setGridUnit('adaptive');
        useEditingContextStore.setState({ snapMode: 'magnetic' });
        useTrackLaneViewStore.getState().leaveClip();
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

    it('says when the letters put notes in, and gives them back', () => {
        const { setArrangement } = useArrangementStore.getState();
        setArrangement({
            name: 'Song', tempoBpm: 120, ppq: 960, graph: { nodes: [], connections: [] },
            sources: { midi: { id: 'midi', kind: 'midi', name: 'Bass', lengthTick: 3840, notes: [] } },
            tracks: [{ id: 'track-1', ref: 'synth', clips: [{ id: 'clip-1', sourceId: 'midi', startTick: 0, lengthTick: 3840 }] }],
        });
        useTrackLaneViewStore.getState().enterClip('track-1', 'clip-1');
        toggleStepEntry();
        render(<HandMarks />);
        fireEvent.click(screen.getByRole('button', { name: 'Letters put notes in. Turn it off' }));
        expect(context().stepEntry.trackId).toBeNull();
        expect(screen.queryAllByRole('button')).toEqual([]);
    });
});
