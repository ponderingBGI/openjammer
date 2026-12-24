import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Knob } from '../Knob/Knob';
import { ParamRow } from '../ParamRow/ParamRow';
import type { Swing } from './Swing';

const swing = (more: Partial<Swing> = {}): Swing => ({ ends: [40, 60], now: 55, depth: 0.2, reach: 0.5, onDepth: vi.fn(), onDone: vi.fn(), ...more });

describe('movement on a control', () => {
    it('is pulled at the dial, and leaves the dial where it is', () => {
        const [moved, turned] = [swing(), vi.fn()];
        render(<Knob label="Cutoff" value={50} min={0} max={100} onChange={turned} swing={moved} />);
        const band = screen.getByRole('slider', { name: 'Cutoff, movement' });
        fireEvent.pointerDown(band, { button: 0, pointerId: 1, clientY: 100 });
        // 15 of 150 pixels up: the end that is pulled goes a tenth of the dial.
        fireEvent.pointerMove(band, { pointerId: 1, clientY: 85 });
        expect(moved.onDepth).toHaveBeenLastCalledWith(0.4);
        // Back to nearly nothing is nothing.
        fireEvent.pointerMove(band, { pointerId: 1, clientY: 114 });
        expect(moved.onDepth).toHaveBeenLastCalledWith(0);
        expect(moved.onDone).not.toHaveBeenCalled();
        fireEvent.pointerUp(band, { pointerId: 1 });
        fireEvent.lostPointerCapture(band, { pointerId: 1 });
        expect(moved.onDone).toHaveBeenCalledTimes(1);
        expect(turned).not.toHaveBeenCalled();
    });

    it('is turned with the arrow keys, under a slider too', () => {
        const moved = swing();
        const { container } = render(<ParamRow label="Tone" value={50} valueText="50" min={0} max={100} swing={moved} />);
        const band = screen.getByRole('slider', { name: 'Tone, movement' });
        expect(container.querySelector<HTMLElement>('.oj-swing-line__band')!.style.cssText).toContain('left: 40%');
        fireEvent.keyDown(band, { key: 'ArrowUp' });
        expect(moved.onDepth).toHaveBeenCalledWith(0.22);
        expect(moved.onDone).toHaveBeenCalledTimes(1);
    });

    it('is not there where nothing moves it', () => {
        render(<Knob label="Cutoff" value={50} min={0} max={100} onChange={() => {}} />);
        expect(screen.getAllByRole('slider')).toHaveLength(1);
    });
});
