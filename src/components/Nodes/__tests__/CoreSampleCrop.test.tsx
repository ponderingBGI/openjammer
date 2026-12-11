import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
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

    it('moves a focused edge with the arrow keys', () => {
        const onCrop = vi.fn();
        const { container } = render(<SampleCrop crop={{ start: 0.5, end: 1 }} onCrop={onCrop} label="s" />);
        const start = container.querySelector('[data-core-crop="start"]') as HTMLElement;
        fireEvent.keyDown(start, { key: 'ArrowLeft', shiftKey: true });
        expect(onCrop).toHaveBeenLastCalledWith({ start: 0.4, end: 1 });
    });
});
