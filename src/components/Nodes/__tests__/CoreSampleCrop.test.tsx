import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render } from '@testing-library/react';
import { SampleCrop } from '../CoreSampleCrop';
import { CROP_GAP, isCropped, moveEdge } from '../../../core/sampleCrop';

/** The crop's box: 200 px wide from x = 100. */
function lay(container: HTMLElement) {
    const box = container.querySelector('.core-crop') as HTMLElement;
    box.getBoundingClientRect = () => ({ left: 100, width: 200, top: 0, height: 40, right: 300, bottom: 40, x: 100, y: 0, toJSON: () => ({}) });
}

describe('the crop of a sample', () => {
    it('keeps each edge on the sample and on its own side of the other', () => {
        expect(moveEdge({ start: 0, end: 1 }, 'start', -0.3)).toEqual({ start: 0, end: 1 });
        expect(moveEdge({ start: 0, end: 0.5 }, 'start', 0.9)).toEqual({ start: 0.5 - CROP_GAP, end: 0.5 });
        expect(moveEdge({ start: 0.4, end: 1 }, 'end', 0.1)).toEqual({ start: 0.4, end: 0.4 + CROP_GAP });
        expect(moveEdge({ start: 0, end: 1 }, 'end', 2)).toEqual({ start: 0, end: 1 });
        // A crop narrower than the gap: the start stays on the sample.
        expect(moveEdge({ start: 0, end: 0.001 }, 'start', 0.5)).toEqual({ start: 0, end: 0.001 });
        expect(moveEdge({ start: 0.999, end: 1 }, 'end', 0.2)).toEqual({ start: 0.999, end: 1 });
        expect(isCropped({ start: 0, end: 1 })).toBe(false);
        expect(isCropped({ start: 0.1, end: 1 })).toBe(true);
    });

    it('follows a drag of an edge and writes it once, when it lets go', () => {
        const onCrop = vi.fn();
        const { container } = render(<SampleCrop crop={{ start: 0, end: 1 }} onCrop={onCrop} label="s" />);
        lay(container);
        const start = container.querySelector('[data-core-crop="start"]') as HTMLElement;
        fireEvent.pointerDown(start, { button: 0, pointerId: 1, clientX: 100 });
        fireEvent.pointerMove(start, { pointerId: 1, clientX: 150 });
        // Shown as it goes, not written.
        expect(start.style.left).toBe('25%');
        expect(start.getAttribute('aria-valuenow')).toBe('0.25');
        expect(onCrop).not.toHaveBeenCalled();
        fireEvent.pointerMove(start, { pointerId: 1, clientX: 160 });
        fireEvent.pointerUp(start, { pointerId: 1, clientX: 160 });
        expect(onCrop).toHaveBeenCalledTimes(1);
        expect(onCrop).toHaveBeenCalledWith({ start: 0.3, end: 1 });
    });

    it('takes in the last move when it is let go before that move is drawn', () => {
        const onCrop = vi.fn();
        const { container } = render(<SampleCrop crop={{ start: 0, end: 1 }} onCrop={onCrop} label="s" />);
        lay(container);
        const start = container.querySelector('[data-core-crop="start"]') as HTMLElement;
        fireEvent.pointerDown(start, { button: 0, pointerId: 1, clientX: 100 });
        fireEvent.pointerMove(start, { pointerId: 1, clientX: 140 });
        // Nothing is drawn between these two.
        act(() => {
            fireEvent.pointerMove(start, { pointerId: 1, clientX: 160 });
            fireEvent.pointerUp(start, { pointerId: 1, clientX: 160 });
        });
        expect(onCrop.mock.calls).toEqual([[{ start: 0.3, end: 1 }]]);
    });

    it('drags the end too, and a drag that ends where it began writes nothing', () => {
        const onCrop = vi.fn();
        const { container } = render(<SampleCrop crop={{ start: 0.2, end: 1 }} onCrop={onCrop} label="s" />);
        lay(container);
        const end = container.querySelector('[data-core-crop="end"]') as HTMLElement;
        fireEvent.pointerDown(end, { button: 0, pointerId: 2, clientX: 300 });
        fireEvent.pointerUp(end, { pointerId: 2, clientX: 300 });
        expect(onCrop).not.toHaveBeenCalled();
        fireEvent.pointerDown(end, { button: 0, pointerId: 2, clientX: 300 });
        // Past the start: held just after it.
        fireEvent.pointerMove(end, { pointerId: 2, clientX: 120 });
        fireEvent.pointerUp(end, { pointerId: 2 });
        expect(onCrop).toHaveBeenCalledWith({ start: 0.2, end: 0.2 + CROP_GAP });
    });

    it('writes only the edge it drags, keeping a change to the other from elsewhere', () => {
        const onCrop = vi.fn();
        const { container, rerender } = render(<SampleCrop crop={{ start: 0, end: 1 }} onCrop={onCrop} label="s" />);
        lay(container);
        const start = container.querySelector('[data-core-crop="start"]') as HTMLElement;
        fireEvent.pointerDown(start, { button: 0, pointerId: 1, clientX: 100 });
        fireEvent.pointerMove(start, { pointerId: 1, clientX: 160 });
        // Someone else moves the end while the start is held.
        rerender(<SampleCrop crop={{ start: 0, end: 0.6 }} onCrop={onCrop} label="s" />);
        const end = container.querySelector('[data-core-crop="end"]') as HTMLElement;
        expect(end.style.left).toBe('60%');
        fireEvent.pointerUp(start, { pointerId: 1 });
        expect(onCrop).toHaveBeenCalledTimes(1);
        expect(onCrop).toHaveBeenCalledWith({ start: 0.3, end: 0.6 });
    });

    it('leaves an edge a wire sets to the wire', () => {
        const onCrop = vi.fn();
        const { container } = render(<SampleCrop crop={{ start: 0.2, end: 1 }} onCrop={onCrop} label="s" driven={{ start: 'lfo.value' }} />);
        lay(container);
        const start = container.querySelector('[data-core-crop="start"]') as HTMLElement;
        const end = container.querySelector('[data-core-crop="end"]') as HTMLElement;
        expect(start.getAttribute('aria-disabled')).toBe('true');
        expect(start.dataset.coreCropFrom).toBe('lfo.value');
        expect(end.getAttribute('aria-disabled')).toBeNull();
        fireEvent.pointerDown(start, { button: 0, pointerId: 1, clientX: 140 });
        fireEvent.pointerMove(start, { pointerId: 1, clientX: 200 });
        fireEvent.pointerUp(start, { pointerId: 1 });
        fireEvent.keyDown(start, { key: 'ArrowRight' });
        expect(start.style.left).toBe('20%');
        expect(onCrop).not.toHaveBeenCalled();
        // The other edge is still its own.
        fireEvent.keyDown(end, { key: 'ArrowLeft', shiftKey: true });
        expect(onCrop).toHaveBeenCalledWith({ start: 0.2, end: 0.9 });
    });

    it('moves a focused edge with the arrow keys', () => {
        const onCrop = vi.fn();
        const { container } = render(<SampleCrop crop={{ start: 0.5, end: 1 }} onCrop={onCrop} label="s" />);
        const start = container.querySelector('[data-core-crop="start"]') as HTMLElement;
        fireEvent.keyDown(start, { key: 'ArrowLeft', shiftKey: true });
        expect(onCrop).toHaveBeenLastCalledWith({ start: 0.4, end: 1 });
    });
});
