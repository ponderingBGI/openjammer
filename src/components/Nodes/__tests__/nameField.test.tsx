// @vitest-environment jsdom
/** A name in the hand: when it is given, when it is left, and that it is given once. */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NameField } from '../NameField';

afterEach(cleanup);

const field = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Name' });
function hold() {
    const [onName, onLeave, outside] = [vi.fn(), vi.fn(), vi.fn()];
    render(<div onKeyDown={outside} onMouseDown={outside} onDoubleClick={outside}><NameField name="Bass" onName={onName} onLeave={onLeave} /></div>);
    return { onName, onLeave, outside };
}

describe('a name in the hand', () => {
    it('is chosen whole, and given once by Enter though the field goes away after', () => {
        const { onName, onLeave } = hold();
        expect(field()).toHaveFocus();
        expect([field().selectionStart, field().selectionEnd]).toEqual([0, 4]);
        fireEvent.change(field(), { target: { value: ' Low end ' } });
        fireEvent.keyDown(field(), { key: 'Enter' });
        fireEvent.blur(field());
        expect(onName.mock.calls).toEqual([['Low end']]);
        expect(onLeave).not.toHaveBeenCalled();
    });

    it('is given by a press elsewhere, and left as it was by Escape', () => {
        const first = hold();
        fireEvent.change(field(), { target: { value: 'Sub' } });
        fireEvent.blur(field());
        expect(first.onName).toHaveBeenCalledWith('Sub');
        cleanup();
        const second = hold();
        fireEvent.change(field(), { target: { value: 'Sub' } });
        fireEvent.keyDown(field(), { key: 'Escape' });
        fireEvent.blur(field());
        expect(second.onLeave).toHaveBeenCalledTimes(1);
        expect(second.onName).not.toHaveBeenCalled();
    });

    it('keeps its keys and presses from the card it stands on', () => {
        const { outside } = hold();
        fireEvent.keyDown(field(), { key: 'e' });
        fireEvent.mouseDown(field());
        fireEvent.doubleClick(field());
        expect(outside).not.toHaveBeenCalled();
    });
});
